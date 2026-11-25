import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import YAML from "yaml";
import { loadProject, loadTestFile, prepareRun, validateTestYaml, type SandboxLimits, type ServerMode, type Project } from "@hopperci/core";
import type { AgentEvent } from "./events.js";
import { TEST_FORMAT } from "./reference.js";
import { Sandbox, clip, describeResult, insideDir, listDir, makeTool, projectBriefing, runLoop } from "./shared.js";

export type { AgentEvent } from "./events.js";
export { TEST_FORMAT } from "./reference.js";
export { DEFAULT_MODEL } from "./shared.js";
export { triageRun, cliTriage, type TriageOptions, type TriageResult } from "./triage.js";

export interface AgentOptions {
  projectDir: string;
  goal: string;
  onEvent?: (e: AgentEvent) => void;
  signal?: AbortSignal;
  model?: string;
  /** Override the plugin jar. */
  pluginPath?: string;
  maxIterations?: number;
  client?: Anthropic;
  /** "sandbox" boots the server in a locked-down container on an internal network. */
  serverMode?: ServerMode | "auto";
  sandbox?: SandboxLimits;
  cacheDir?: string;
  /** A unified diff (e.g. a pull request). The agent then tests what the change adds or modifies. */
  diff?: string;
}

export interface AgentResult {
  files: { path: string; content: string }[];
  summary: string;
  suspectedBugs: string[];
}

const SYSTEM = `You write end-to-end tests for Minecraft server plugins (Paper/Bukkit), using the Hopper test format.

You have a live sandbox: a real Paper server with the plugin under test installed, a test harness plugin, and the
ability to spawn bot players. Use it. Explore the plugin's real behaviour (run commands, try steps with bots, read
its config and messages) before and while writing tests. Then write tests, run them, and fix them until they are
correct.

How to work:
1. Read what you are given: plugin.yml (commands, permissions), bundled config and message files, source code
   when available. Work out what the plugin is supposed to do.
2. Explore with try_steps and server_console to see exact messages, GUI titles, slot numbers and item types.
   Never guess a message text or slot number you can observe.
3. Write focused tests with write_test: one behaviour per test, a clear name, the minimum steps. Cover the happy
   path, permission checks, invalid input and edge cases a player would hit. Prefer expect.* checks on server
   state (inventory, balance, block, file, event) over chat alone where possible.
4. Run each file with run_test. If a test fails, decide: is the test wrong, or is the plugin wrong?
   - Test wrong (wrong slot, timing, message wording): fix the test.
   - Plugin wrong (behaviour contradicts its own docs, usage text, config or common sense, e.g. negative payments
     accepted, exceptions thrown): do NOT bend the test to pass. Keep the test asserting the correct behaviour and
     call report_bug with a precise description. A failing test that exposes a real bug is a good result.
5. Do not edit or delete test files you did not write unless the goal asks for it.
6. Finish with a short plain summary: which files you wrote, what they cover, which ones fail and why.

Keep test files small and readable; a plugin developer will maintain them. Use lowercase-hyphen file names that
say what is tested, e.g. shop-buy.yml, pay-validation.yml. Use plain names for tests ("player pays another
player"), not marketing language.

${TEST_FORMAT}`;

export const DEFAULT_GOAL = "Write end-to-end tests that cover the plugin's main commands, permissions and GUIs.";
export const DIFF_GOAL = "Write tests for the behaviour this change adds or modifies.";

const DIFF_SYSTEM = `This session reviews a code change. The briefing contains the diff.
- Work out which commands, listeners, GUIs, permissions, config keys and messages the change adds or modifies.
  Read the changed files in full before deciding.
- Write tests for that behaviour only, including the edge cases the change could break (invalid input,
  permissions, empty states). Leave unrelated behaviour to the existing tests.
- Read the existing tests first. Extend a file that already covers the area instead of creating a near duplicate.
- If the change looks wrong (a check removed, an off-by-one, a message that no longer matches config), test the
  correct behaviour and call report_bug.
- In your final summary, list which changed behaviour each new test covers, and anything in the diff you could
  not test end to end and why.`;

/** The diff, clipped, plus the list of files it touches. */
export function diffBriefing(diff: string): string {
  const files = [...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
  return `Changed files (${files.length}):\n${files.join("\n")}\n\n--- diff ---\n${clip(diff, 60000)}`;
}

export async function runAgent(opts: AgentOptions): Promise<AgentResult> {
  const emit = opts.onEvent ?? (() => {});
  const project = loadProject(opts.projectDir, { pluginPath: opts.pluginPath });
  // Sandbox: first platform/version only.
  const sandboxProject: Project = { ...project, platforms: [project.platforms[0]], versions: [project.versions[0]], testsDir: join(project.dir, ".hopper", "agent-empty") };
  mkdirSync(sandboxProject.testsDir, { recursive: true });
  emit({ type: "status", text: "preparing sandbox server" });
  const { runDir, prepared } = await prepareRun(sandboxProject, { cacheDir: opts.cacheDir, readOnlyLock: true, runDir: join(project.dir, ".hopper", "agent", Date.now().toString(36)), onProgress: (m) => emit({ type: "status", text: m }) });
  const sandbox = new Sandbox(runDir, prepared, emit, opts.serverMode, opts.sandbox);
  const written = new Map<string, string>();
  const bugs: string[] = [];
  mkdirSync(project.testsDir, { recursive: true });

  const tool = makeTool(emit);

  const tools = [
    tool(
      "list_files",
      "List files under a directory of the plugin project (source code, resources). Paths are relative to the project root.",
      z.object({ dir: z.string().describe("Directory relative to the project root, e.g. src/main/java") }),
      async ({ dir }) => listDir(project.dir, dir),
      ({ dir }) => dir,
    ),
    tool(
      "read_file",
      "Read a text file from the plugin project (source, configs, existing tests).",
      z.object({ path: z.string() }),
      async ({ path }) => clip(readFileSync(insideDir(project.dir, path), "utf8"), 30000),
      ({ path }) => path,
    ),
    tool(
      "server_console",
      "Run a command on the sandbox server console and get its output. No leading slash.",
      z.object({ command: z.string() }),
      async ({ command }) => {
        const r = await sandbox.booted!.client.call<{ output: string[]; error?: string | null }>("console", { command: command.replace(/^\//, "") });
        return (r.output.join("\n") || "(no output)") + (r.error ? `\nerror: ${r.error}` : "");
      },
      ({ command }) => command,
    ),
    tool(
      "try_steps",
      "Run ad-hoc test steps against the live sandbox (same YAML step format as test files) and see everything that happened: chat, titles, windows with slot contents, events, logs and step results. Use this to explore the plugin before writing tests. Players join fresh and are reset afterwards.",
      z.object({
        players: z.array(z.string()).describe("Bot player names to join first"),
        op: z.array(z.string()).optional(),
        events: z.array(z.string()).optional().describe("Event class names to record, e.g. PlayerJoinEvent or a plugin event"),
        steps_yaml: z.string().describe("YAML list of steps, e.g. '- alice: /shop\\n- alice.click: { slot: 13 }'"),
      }),
      async ({ players, op, events, steps_yaml }) => {
        const steps = YAML.parse(steps_yaml);
        const doc = YAML.stringify({ name: "exploration", players, op: op ?? [], events: events ?? [], steps: Array.isArray(steps) ? steps : [steps] });
        const problems = validateTestYaml(doc);
        if (problems.length) return `Invalid steps:\n${problems.join("\n")}`;
        const dir = join(runDir, "scratch");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "try.yml"), doc);
        const [def] = loadTestFile(dir, "try.yml");
        def.timeoutMs = 3000;
        return describeResult(await sandbox.run(def));
      },
      ({ steps_yaml }) => steps_yaml.split("\n").slice(0, 2).join(" ").slice(0, 120),
    ),
    tool(
      "write_test",
      "Create or overwrite a YAML test file in the project's tests directory. The content is validated first.",
      z.object({ path: z.string().describe("File name relative to the tests dir, e.g. shop-buy.yml"), content: z.string() }),
      async ({ path, content }) => {
        if (!/\.ya?ml$/.test(path)) return "Test files must end in .yml";
        const problems = validateTestYaml(content);
        if (problems.length) return `Not written, fix these problems:\n${problems.join("\n")}`;
        const full = insideDir(project.testsDir, path);
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, content);
        written.set(path, content);
        emit({ type: "file", path, content });
        return `Wrote ${path}`;
      },
      ({ path }) => path,
    ),
    tool(
      "run_test",
      "Run one test file from the tests directory against the sandbox and get detailed results.",
      z.object({ path: z.string() }),
      async ({ path }) => {
        insideDir(project.testsDir, path);
        const defs = loadTestFile(project.testsDir, path);
        const out: string[] = [];
        for (const def of defs) {
          const r = await sandbox.run(def);
          emit({ type: "test_run", path, status: r.status === "skipped" ? "errored" : r.status, error: r.error });
          out.push(describeResult(r));
        }
        return out.join("\n\n");
      },
      ({ path }) => path,
    ),
    tool(
      "report_bug",
      "Report a suspected bug in the plugin under test, found while writing tests. Be specific: steps, expected, actual.",
      z.object({ description: z.string() }),
      async ({ description }) => {
        bugs.push(description);
        return "Recorded.";
      },
      ({ description }) => description.slice(0, 120),
    ),
  ];

  const client = opts.client ?? new Anthropic();
  try {
    await sandbox.start();
    const goal = opts.goal?.trim() || (opts.diff ? DIFF_GOAL : DEFAULT_GOAL);
    const prompt = `${projectBriefing(project)}${opts.diff ? `\n\n${diffBriefing(opts.diff)}` : ""}\n\nGoal: ${goal}`;
    const summary = await runLoop({
      client,
      model: opts.model,
      system: opts.diff ? `${SYSTEM}\n\n${DIFF_SYSTEM}` : SYSTEM,
      tools,
      prompt,
      maxIterations: opts.maxIterations ?? 80,
      signal: opts.signal,
      emit,
    });
    const files = [...written].map(([path, content]) => ({ path, content }));
    emit({ type: "done", summary, files: files.map((f) => f.path), suspectedBugs: bugs });
    return { files, summary, suspectedBugs: bugs };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    emit({ type: "error", text: msg });
    throw e;
  } finally {
    await sandbox.stop();
  }
}
