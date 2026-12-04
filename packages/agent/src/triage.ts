import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import {
  listJarClasses,
  listTestFiles,
  loadProject,
  loadTestFile,
  prepareRun,
  readJarResources,
  readPluginMeta,
  type CellResult,
  type Platform,
  type Project,
  type RunResult,
  type SandboxLimits,
  type ServerMode,
  type TestResult,
} from "@hopperci/core";
import type { AgentEvent } from "./events.js";
import { TEST_FORMAT } from "./reference.js";
import { Sandbox, clip, describeResult, insideDir, listDir, makeTool, runLoop } from "./shared.js";

export type Verdict = "plugin_bug" | "test_bug" | "flaky" | "environment" | "unknown";

export interface TriageOptions {
  result: RunResult;
  cellKey: string;
  testName: string;
  serverLog: string;
  pluginJar?: string;
  sourceDir?: string;
  testsDir?: string;
  onEvent?: (e: AgentEvent) => void;
  signal?: AbortSignal;
  model?: string;
  /** Project with hopper.yml, so a re-run gets the same dependencies and files. Optional. */
  projectDir?: string;
  serverMode?: ServerMode | "auto";
  sandbox?: SandboxLimits;
  cacheDir?: string;
  client?: Anthropic;
  maxIterations?: number;
}

export interface TriageResult {
  verdict: Verdict;
  summary: string;
  details: string;
  fixes: { path: string; content: string }[];
}

const SYSTEM = `You triage failing end-to-end tests of Minecraft server plugins (Paper/Bukkit). Hopper ran the plugin on a
real server with bot players; one test failed. Find out why and say who has to act.

Verdicts:
- plugin_bug: the plugin behaves wrongly (exception, wrong state, contradicts its own usage text, config or
  messages, or common sense such as accepting negative payments).
- test_bug: the test expects something the plugin never promised (wrong slot, outdated message text, wrong item id,
  missing setup step, timing assumption, name collision).
- flaky: the test passes and fails on the same code without a change (show re-run evidence).
- environment: the server or setup is at fault (dependency missing or incompatible, version-specific API change,
  bot protocol problem, out of memory, watchdog stall caused by the machine).
- unknown: you could not decide with the evidence available. Say what is missing.

How to work:
1. Start with get_failure. Compare with the same test on other server versions (it lists them): a failure on one
   version only points at a version difference.
2. Read the server log around the failing tick. Stack traces from the plugin are strong evidence.
3. Read the test file and the plugin's source or bundled config and messages to see what the plugin promises.
4. If you suspect flakiness and rerun_test is available, re-run the test (at most 5 times) before saying flaky.
5. Call finish exactly once. Keep summary to one or two sentences a plugin developer can act on. Put the evidence
   in details: the step, what was expected, what happened, the log lines or source lines that prove it.
6. fixes: for test_bug, give the complete corrected test file (path "tests/<file>"). For plugin_bug, give a
   corrected source file only when you read it and the fix is small and certain (path "source/<path>").
   Otherwise leave fixes empty. Never weaken a test to hide a plugin bug.

${TEST_FORMAT}`;

const FinishInput = z.object({
  verdict: z.enum(["plugin_bug", "test_bug", "flaky", "environment", "unknown"]),
  summary: z.string().describe("One or two sentences: what is wrong and who should act."),
  details: z.string().describe("Evidence: failing step, expected vs actual, log or source lines."),
  fixes: z
    .array(z.object({ path: z.string().describe('"tests/<file>" or "source/<path>"'), content: z.string().describe("Complete new file content") }))
    .describe("Complete corrected files, or an empty list"),
});

function findCell(result: RunResult, cellKey: string): CellResult {
  const cell = result.cells.find((c) => c.key === cellKey);
  if (!cell) throw new Error(`no cell ${cellKey} in run ${result.id} (cells: ${result.cells.map((c) => c.key).join(", ")})`);
  return cell;
}

function findTest(cell: CellResult, name: string): TestResult {
  const t = cell.tests.find((x) => x.name === name) ?? cell.tests.find((x) => x.name.toLowerCase().includes(name.toLowerCase()));
  if (!t) throw new Error(`no test "${name}" in ${cell.key}`);
  return t;
}

function failureReport(result: RunResult, cell: CellResult, test: TestResult): string {
  const lines = [
    `Run ${result.id}, project ${result.project}, plugin ${result.plugin ? `${result.plugin.name} ${result.plugin.version}` : "none"}`,
    `Server: ${cell.platform} ${cell.version} (build ${cell.serverBuild ?? "?"}), boot ${cell.bootMs} ms${cell.error ? `, cell error: ${cell.error}` : ""}`,
    `Test file: ${test.file}${test.attempts && test.attempts > 1 ? `, attempts ${test.attempts}${test.flaky ? " (passed on retry)" : ""}` : ""}`,
    "",
    describeResult(test),
  ];
  const others = result.cells
    .filter((c) => c.key !== cell.key)
    .map((c) => {
      const t = c.tests.find((x) => x.name === test.name && x.file === test.file);
      return `  ${c.key}: ${t ? `${t.status}${t.error ? ` (${t.error.split("\n")[0].slice(0, 160)})` : ""}` : c.error ? `cell errored: ${c.error.split("\n")[0]}` : "not run"}`;
    });
  if (others.length) lines.push("", "Same test on other servers:", ...others);
  const sameFile = cell.tests.filter((t) => t.file === test.file && t.name !== test.name).map((t) => `  ${t.name}: ${t.status}`);
  if (sameFile.length) lines.push("", "Other tests in the same file on this server:", ...sameFile);
  if (cell.pluginErrors.length) lines.push("", `Plugin errors on this server (${cell.pluginErrors.length}):`, ...cell.pluginErrors.slice(0, 5).map((e) => `  [${e.level}] ${e.message}\n    ${(e.thrown ?? "").split("\n").slice(0, 6).join("\n    ")}`));
  if (cell.watchdog.length) lines.push("", "Watchdog stalls:", ...cell.watchdog.slice(0, 5).map((w) => `  ${w}`));
  if (cell.metricsSummary) lines.push("", `Server performance: ${JSON.stringify(cell.metricsSummary)}`);
  return clip(lines.join("\n"), 20000);
}

function sandboxProject(opts: TriageOptions, cell: CellResult): Project {
  const platform = cell.platform as Platform;
  if (opts.projectDir && existsSync(join(opts.projectDir, "hopper.yml"))) {
    const p = loadProject(opts.projectDir, { pluginPath: opts.pluginJar, platforms: [platform], versions: [cell.version] });
    return { ...p, testsDir: join(p.dir, ".hopper", "agent-empty") };
  }
  const dir = join(tmpdir(), `hopper-triage-${Date.now().toString(36)}`);
  mkdirSync(join(dir, "tests"), { recursive: true });
  writeFileSync(join(dir, "hopper.yml"), `name: ${JSON.stringify(opts.result.project)}\nserver:\n  platform: ${platform}\n  version: ${JSON.stringify(cell.version)}\ntests: tests\n`);
  return loadProject(dir, { pluginPath: opts.pluginJar });
}

export async function triageRun(opts: TriageOptions): Promise<TriageResult> {
  const emit = opts.onEvent ?? (() => {});
  const cell = findCell(opts.result, opts.cellKey);
  const test = findTest(cell, opts.testName);
  const logLines = opts.serverLog.replace(/\x1b\[[0-9;]*m/g, "").split(/\r?\n/);
  let finished: TriageResult | null = null;
  let sandbox: Sandbox | null = null;
  const tool = makeTool(emit);

  const tools: any[] = [
    tool("get_failure", "The failing test: every step with its status and error, the actual values seen, the timeline (chat, windows, events, logs), and the same test on other server versions.", z.object({}), async () => failureReport(opts.result, cell, test), () => test.name),
    tool(
      "read_server_log",
      "Read the server log. Give a regex to get matching lines with 3 lines of context, or a line range.",
      z.object({ grep: z.string().optional(), from: z.number().int().optional(), to: z.number().int().optional() }),
      async ({ grep, from, to }) => {
        if (grep) {
          const re = new RegExp(grep, "i");
          const keep = new Set<number>();
          logLines.forEach((l, i) => {
            if (re.test(l)) for (let k = Math.max(0, i - 3); k <= Math.min(logLines.length - 1, i + 3); k++) keep.add(k);
          });
          const out = [...keep].sort((a, b) => a - b).slice(0, 400).map((i) => `${i + 1}: ${logLines[i]}`);
          return out.length ? clip(out.join("\n"), 30000) : "(no match)";
        }
        const a = Math.max(1, from ?? Math.max(1, logLines.length - 200));
        const b = Math.min(logLines.length, to ?? a + 300);
        return `lines ${a}-${b} of ${logLines.length}\n` + logLines.slice(a - 1, b).map((l, i) => `${a + i}: ${l}`).join("\n");
      },
      (i) => i.grep ?? `${i.from ?? "end"}-${i.to ?? ""}`,
    ),
  ];

  if (opts.pluginJar && existsSync(opts.pluginJar)) {
    const jar = opts.pluginJar;
    tools.push(
      tool(
        "plugin_info",
        "plugin.yml of the plugin under test, its bundled text files (configs, messages) and its class list.",
        z.object({}),
        async () => {
          const meta = readPluginMeta(jar);
          const files = readJarResources(jar, 80_000).map((r) => `--- ${r.path} ---\n${clip(r.content, 10000)}`);
          return clip(`${JSON.stringify(meta, null, 2)}\n\n${files.join("\n\n")}\n\nClasses:\n${listJarClasses(jar).slice(0, 300).join("\n")}`, 60000);
        },
        () => basename(jar),
      ),
    );
  }
  if (opts.sourceDir && existsSync(opts.sourceDir)) {
    const root = resolve(opts.sourceDir);
    tools.push(
      tool("list_source", "List plugin source files. Paths are relative to the source root.", z.object({ dir: z.string().describe('"." for everything') }), async ({ dir }) => listDir(root, dir), (i) => i.dir),
      tool("read_source", "Read a plugin source file.", z.object({ path: z.string() }), async ({ path }) => clip(readFileSync(insideDir(root, path), "utf8"), 40000), (i) => i.path),
    );
  }
  if (opts.testsDir && existsSync(opts.testsDir)) {
    const root = resolve(opts.testsDir);
    tools.push(
      tool("list_tests", "List test files.", z.object({}), async () => listTestFiles(root).join("\n") || "(none)", () => ""),
      tool("read_test", "Read a test file (path relative to the tests folder).", z.object({ path: z.string() }), async ({ path }) => clip(readFileSync(insideDir(root, path), "utf8"), 30000), (i) => i.path),
    );
    if (/\.ya?ml$/.test(test.file) && existsSync(join(root, test.file))) {
      tools.push(
        tool(
          "rerun_test",
          "Re-run the failing test on a fresh sandbox server of the same platform and version, several times, to check whether it fails every time. Slow: about 30 s to boot plus the test.",
          z.object({ times: z.number().int().min(1).max(5) }),
          async ({ times }) => {
            if (!sandbox) {
              const { runDir, prepared } = await prepareRun(sandboxProject(opts, cell), {
                cacheDir: opts.cacheDir,
                readOnlyLock: true,
                runDir: join(tmpdir(), `hopper-triage-run-${Date.now().toString(36)}`),
                onProgress: (m) => emit({ type: "status", text: m }),
              });
              sandbox = new Sandbox(runDir, prepared, emit, opts.serverMode, opts.sandbox);
              await sandbox.start();
            }
            const def = loadTestFile(root, test.file).find((d) => d.name === test.name);
            if (!def) return `test "${test.name}" not found in ${test.file}`;
            const results: TestResult[] = [];
            for (let i = 0; i < times; i++) {
              const named = def.rename && def.uniqueNames !== false ? def.rename(Object.fromEntries(def.players.map((p) => [p, `${p.slice(0, 11)}_${Math.random().toString(36).slice(2, 6)}`]))) : def;
              const runs = await sandbox.runFile([named]);
              // A failed beforeAll or afterAll explains the run better than the test's own result.
              const r = runs.find((x) => x.status !== "passed" && x.status !== "skipped") ?? runs.find((x) => x.name === def.name)!;
              results.push(r);
              emit({ type: "test_run", path: test.file, status: r.status === "skipped" ? "errored" : r.status, error: r.error });
            }
            const passed = results.filter((r) => r.status === "passed").length;
            const lastFail = [...results].reverse().find((r) => r.status !== "passed");
            return `${passed} of ${times} runs passed.${lastFail ? `\n\nLast failing run:\n${describeResult(lastFail)}` : ""}`;
          },
          (i) => `${i.times}x`,
        ),
      );
    }
  }
  tools.push(
    tool(
      "finish",
      "Give the verdict. Call once, then stop.",
      FinishInput,
      async (input) => {
        finished = { verdict: input.verdict, summary: input.summary, details: input.details, fixes: input.fixes };
        return "Recorded. End your turn now.";
      },
      (i) => i.verdict,
      { strict: true },
    ),
  );

  const client = opts.client ?? new Anthropic();
  try {
    const last = await runLoop({
      client,
      model: opts.model,
      system: SYSTEM,
      tools,
      prompt: `Test "${test.name}" (${test.file}) ${test.status} on ${cell.key}: ${test.error ?? "no error message"}.\nAvailable: ${tools.map((t) => t.name).join(", ")}.\nFind out why.`,
      maxIterations: opts.maxIterations ?? 40,
      signal: opts.signal,
      emit,
    });
    const out: TriageResult = finished ?? { verdict: "unknown", summary: last || "The agent ended without a verdict.", details: "", fixes: [] };
    emit({ type: "done", summary: `${out.verdict}: ${out.summary}`, files: out.fixes.map((f) => f.path), suspectedBugs: out.verdict === "plugin_bug" ? [out.summary] : [] });
    return out;
  } catch (e) {
    emit({ type: "error", text: e instanceof Error ? e.message : String(e) });
    throw e;
  } finally {
    await (sandbox as Sandbox | null)?.stop();
  }
}

/**
 * `hopper triage [runDir] [--test name] [--cell key] [--no-rerun]`, for the CLI to wire in.
 * Defaults to the newest run in ./.hopper/runs and its first failing test. Writes fixes to <runDir>/triage/.
 */
export async function cliTriage(argv: string[], print: (s: string) => void = (s) => console.log(s)): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { test: { type: "string" }, cell: { type: "string" }, "no-rerun": { type: "boolean" }, project: { type: "string" }, model: { type: "string" } },
  });
  const projectDir = resolve(values.project ?? ".");
  let runDir = positionals[0] ? resolve(positionals[0]) : "";
  if (!runDir) {
    const runs = join(projectDir, ".hopper", "runs");
    const latest = existsSync(runs)
      ? readdirSync(runs)
          .filter((d) => existsSync(join(runs, d, "result.json")))
          .sort((a, b) => statSync(join(runs, b)).mtimeMs - statSync(join(runs, a)).mtimeMs)[0]
      : undefined;
    if (!latest) throw new Error("no finished run in .hopper/runs; run hopper test first or pass a run folder");
    runDir = join(runs, latest);
  }
  const result: RunResult = JSON.parse(readFileSync(join(runDir, "result.json"), "utf8"));
  const failing = result.cells.flatMap((c) => c.tests.filter((t) => t.status === "failed" || t.status === "errored").map((t) => ({ c, t })));
  const pick = failing.find(({ c, t }) => (!values.cell || c.key === values.cell) && (!values.test || t.name.toLowerCase().includes(values.test.toLowerCase())));
  if (!pick) {
    print(failing.length ? "no failing test matches --test/--cell" : "every test passed; nothing to triage");
    return failing.length ? 2 : 0;
  }
  const logPath = join(runDir, pick.c.logFile);
  const pluginJar = result.plugin ? join(runDir, "cells", pick.c.key, "server", "plugins", result.plugin.file) : undefined;
  const src = ["src/main/java", "src/main/kotlin", "src"].map((d) => join(projectDir, d)).find((d) => existsSync(d));
  let testsDir = join(runDir, "tests");
  try {
    testsDir = loadProject(projectDir).testsDir;
  } catch {
    // no hopper.yml here: use the copy stored with the run
  }
  print(`hopper triage  ${pick.t.name} on ${pick.c.key}\n`);
  const out = await triageRun({
    result,
    cellKey: pick.c.key,
    testName: pick.t.name,
    serverLog: existsSync(logPath) ? readFileSync(logPath, "utf8") : "",
    pluginJar: pluginJar && existsSync(pluginJar) ? pluginJar : undefined,
    sourceDir: src,
    testsDir: values["no-rerun"] ? undefined : testsDir,
    projectDir,
    model: values.model,
    onEvent: (e) => {
      if (e.type === "tool") print(`  > ${e.name} ${e.summary}`);
      else if (e.type === "status") print(`  ${e.text}`);
      else if (e.type === "test_run") print(`    ${e.status} ${e.path}`);
      else if (e.type === "error") print(`  error: ${e.text}`);
    },
  });
  print(`\n${out.verdict}\n${out.summary}\n\n${out.details}`);
  if (out.fixes.length) {
    const dir = join(runDir, "triage");
    for (const f of out.fixes) {
      const target = insideDir(dir, f.path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, f.content);
    }
    print(`\nproposed fixes written to ${relative(process.cwd(), dir) || dir}/`);
  }
  return 0;
}
