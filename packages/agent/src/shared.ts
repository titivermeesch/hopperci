import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import YAML from "yaml";
import {
  FileHookTracker,
  TestContext,
  bootCell,
  listJarClasses,
  listTestFiles,
  readJarResources,
  readPluginMeta,
  runTest,
  skippedResult,
  type BootedCell,
  type SandboxLimits,
  type ServerMode,
  type PreparedRun,
  type Project,
  type TestDef,
  type TestResult,
} from "@hopperci/core";
import type { AgentEvent } from "./events.js";

export const DEFAULT_MODEL = process.env.HOPPER_AGENT_MODEL ?? "claude-opus-5-5";

export function clip(s: string, n = 6000): string {
  return s.length > n ? s.slice(0, n) + `\n... (${s.length - n} more characters)` : s;
}

export function describeResult(r: TestResult): string {
  const lines = [`${r.status.toUpperCase()}: ${r.name}${r.error ? `\n  error: ${r.error}` : ""}`];
  for (const s of r.steps) {
    lines.push(`  [${s.status}] ${s.label}${s.error ? ` -> ${s.error}` : ""}${s.actual !== undefined ? `\n      actual: ${clip(JSON.stringify(s.actual), 800)}` : ""}`);
  }
  const seen = r.timeline
    .filter((e) => e.kind !== "action" && e.kind !== "position")
    .map((e) => {
      switch (e.kind) {
        case "chat":
          return `  ${e.player} ${e.position === "actionbar" ? "action bar" : "chat"}: ${e.text}`;
        case "title":
          return `  ${e.player} ${e.type}: ${e.text}`;
        case "window":
          return e.action === "open" ? `  ${e.player} window opened "${e.title}": ${(e.items ?? []).map((i) => `${i.slot}=${i.amount}x${i.type}${i.name ? `("${i.name}")` : ""}`).join(", ")}` : `  ${e.player} window closed`;
        case "event":
          return `  event ${e.name} ${JSON.stringify(e.fields)}`;
        case "log":
          return `  log ${e.level} ${e.message}${e.thrown ? "\n    " + e.thrown.split("\n").slice(0, 8).join("\n    ") : ""}`;
        case "console":
          return `  console> ${e.command}: ${e.output.join(" | ")}`;
        case "kick":
          return `  ${e.player} kicked: ${e.reason}`;
      }
      return "";
    });
  if (seen.length) lines.push("observed:", ...seen);
  return clip(lines.join("\n"), 12000);
}

export class Sandbox {
  booted: BootedCell | null = null;
  constructor(
    public runDir: string,
    public prepared: PreparedRun,
    private onEvent: (e: AgentEvent) => void,
    private mode: ServerMode | "auto" = "auto",
    private limits?: SandboxLimits,
  ) {}

  async start() {
    const cell = this.prepared.cells[0];
    this.onEvent({ type: "status", text: `booting ${cell.platform} ${cell.version}` });
    this.booted = await bootCell(this.runDir, this.prepared, cell, { mode: this.mode, sandbox: this.limits });
    for (const b of this.booted.backends) {
      b.client.on("log", (l) => this.ctx?.onLog(l));
      b.client.on("event", (e) => this.ctx?.onEvent(e));
    }
    this.onEvent({ type: "status", text: "sandbox server ready" });
  }

  ctx: TestContext | null = null;

  newContext(timeoutMs: number) {
    const cell = this.prepared.cells[0];
    const b = this.booted!;
    const ctx = new TestContext(b.client, b.connect.host, b.connect.port, cell.botVersion, timeoutMs);
    for (const backend of b.backends) ctx.servers.set(backend.name, backend.client);
    ctx.defaultServer = b.defaultName;
    return ctx;
  }

  async run(def: Parameters<typeof runTest>[1]): Promise<TestResult> {
    const ctx = this.newContext(def.timeoutMs ?? this.prepared.timeoutMs);
    this.ctx = ctx;
    try {
      const ignore = (this.prepared.ignoreLogs ?? []).map((r) => new RegExp(r));
      return await runTest(ctx, def, this.prepared.plugin?.name ?? null, this.prepared.failOnPluginErrors, ignore);
    } finally {
      this.ctx = null;
    }
  }

  /** Runs tests from one file in order, with the file's beforeAll and afterAll around them. Failed hooks are included. */
  async runFile(defs: TestDef[]): Promise<TestResult[]> {
    const out: TestResult[] = [];
    const hooks = new FileHookTracker(async (hook) => this.run(hook));
    for (const def of defs) {
      const { skip, results } = await hooks.enter(def);
      out.push(...results, skip ? skippedResult(def, skip) : await this.run(def));
    }
    out.push(...(await hooks.leave()));
    return out;
  }

  async stop() {
    await this.booted?.stop().catch(() => {});
  }
}

export function projectBriefing(project: Project): string {
  const parts: string[] = [`Project: ${project.name}`, `Server: ${project.platforms.join(", ")} ${project.versions.join(", ")}`];
  if (project.pluginPath && existsSync(project.pluginPath)) {
    const meta = readPluginMeta(project.pluginPath);
    parts.push(`Plugin under test: ${meta.name} ${meta.version} (main ${meta.main})${meta.description ? ` - ${meta.description}` : ""}`);
    parts.push("plugin.yml commands:\n" + YAML.stringify(meta.commands || {}));
    parts.push("plugin.yml permissions:\n" + YAML.stringify(meta.permissions || {}));
    if (meta.depend.length || meta.softdepend.length) parts.push(`depend: ${meta.depend.join(", ")}; softdepend: ${meta.softdepend.join(", ")}`);
    for (const r of readJarResources(project.pluginPath, 60_000)) {
      if (/^(plugin|paper-plugin)\.yml$/.test(r.path)) continue;
      parts.push(`--- bundled file ${r.path} ---\n${clip(r.content, 8000)}`);
    }
    const classes = listJarClasses(project.pluginPath).filter((c) => !c.startsWith("META-INF"));
    parts.push(`Classes in jar (${classes.length}):\n${classes.slice(0, 150).join("\n")}`);
  }
  if (project.plugins.length) parts.push(`Dependency plugins installed: ${project.plugins.join(", ")}`);
  const existing = listTestFiles(project.testsDir);
  parts.push(existing.length ? `Existing test files in ${relative(project.dir, project.testsDir)}/: ${existing.join(", ")}` : "No tests exist yet.");
  const src = ["src/main/java", "src/main/kotlin", "src"].map((d) => join(project.dir, d)).find((d) => existsSync(d));
  parts.push(src ? `Source code is available under ${relative(project.dir, src)}/ (use list_files and read_file).` : "No source code is available; rely on the jar contents and the sandbox.");
  return parts.join("\n\n");
}

export function insideDir(root: string, p: string): string {
  const full = resolve(root, p);
  const rel = relative(root, full);
  if (rel === ".." || rel.startsWith(".." + sep) || resolve(rel) === rel) throw new Error(`path ${p} is outside the project`);
  return full;
}


type Emit = (e: AgentEvent) => void;

/** Exceptions become error text for the model instead of ending the loop. */
export function makeTool(emit: Emit) {
  return <S extends z.ZodType>(name: string, description: string, inputSchema: S, run: (input: z.infer<S>) => Promise<string>, summarize: (input: z.infer<S>) => string, extra: Record<string, unknown> = {}) =>
    betaZodTool({
      name,
      description,
      inputSchema,
      ...extra,
      run: async (input) => {
        emit({ type: "tool", name, summary: summarize(input) });
        try {
          const out = await run(input);
          emit({ type: "tool_result", name, ok: true, summary: out.split("\n")[0].slice(0, 200) });
          return out;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          emit({ type: "tool_result", name, ok: false, summary: msg.slice(0, 200) });
          return `Error: ${msg}`;
        }
      },
    });
}

export function listDir(root: string, dir: string, limit = 400): string {
  const start = insideDir(root, dir);
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      if (f.startsWith(".") || f === "build" || f === "node_modules" || f === "target") continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(root, p));
      if (out.length > limit) return;
    }
  };
  walk(start);
  return out.join("\n") || "(empty)";
}

export async function runLoop(opts: {
  client: Anthropic;
  model?: string;
  system: string;
  tools: any[];
  prompt: string;
  maxIterations: number;
  signal?: AbortSignal;
  emit: Emit;
}): Promise<string> {
  const runner = opts.client.beta.messages.toolRunner(
    {
      model: opts.model ?? DEFAULT_MODEL,
      max_tokens: 16000,
      max_iterations: opts.maxIterations,
      system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      cache_control: { type: "ephemeral" },
      tools: opts.tools,
      messages: [{ role: "user", content: opts.prompt }],
    } as any,
    { signal: opts.signal },
  );
  let last = "";
  for await (const message of runner as AsyncIterable<Anthropic.Beta.BetaMessage>) {
    if (message.stop_reason === "refusal") throw new Error("the model declined this request");
    const text = message.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("\n").trim();
    if (text) {
      last = text;
      if (message.stop_reason === "tool_use") opts.emit({ type: "thinking", text });
    }
  }
  return last;
}
