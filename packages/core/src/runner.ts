import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";
import { HarnessClient, type HarnessEvent, type HarnessLog } from "./harness-client.js";
import { TestContext } from "./context.js";
import type { PreparedCell, PreparedRun } from "./prepare.js";
import type { CellResult, LogEntry, PerfSample, RunResult, Status, StepResult, TestResult } from "./results.js";
import { emptySummary } from "./results.js";
import { ServerProcess, dockerAvailable, findJava, type SandboxLimits, type ServerMode } from "./server.js";
import { FileHookTracker, hookDef, loadTestFile, skippedResult, uniqueNamesFor, withHooks, type FileHooks, type TestDef } from "./tests.js";
import { explainBootFailure, flatSurfaceY } from "./compat.js";
import { MetricsSampler, summarize } from "./perf.js";
import { ServiceSet, renderTemplates, servicesFromEnv } from "./services.js";
import { renderBungeeConfig, renderVelocityConfig } from "./network.js";
import { assignBedrockPort } from "./bedrock-setup.js";
import { CoverageCollector } from "./coverage.js";
import { captureView, closeBrowser, slug } from "./shots.js";
import { startCamera, type CameraController } from "./camera/index.js";
import { DEFAULT_CACHE } from "./prepare.js";
import { makeLifecycle } from "./restart.js";

import { readPluginMeta } from "./plugin-meta.js";
import { freePort } from "./server.js";
import { spawnSync } from "node:child_process";
import { buildArgs, drainHooks, drainRegistry, type Hook } from "./sdk.js";
import { errorMessage, parseDuration, sleep } from "./util.js";

export type RunEvent =
  | { type: "run:start"; id: string; cells: string[]; tests: number }
  | { type: "cell:start"; cell: string }
  | { type: "cell:booted"; cell: string; bootMs: number }
  | { type: "cell:end"; cell: string; status: Status; error: string | null }
  | { type: "test:start"; cell: string; file: string; name: string }
  | { type: "test:end"; cell: string; file: string; name: string; status: Status; error: string | null; durationMs: number }
  | { type: "server:line"; cell: string; line: string }
  | { type: "run:end"; status: Status; summary: RunResult["summary"] };

export interface ExecuteOptions {
  mode?: ServerMode | "auto";
  onEvent?: (e: RunEvent) => void;
  /** Only run tests whose name or file contains this text. */
  filter?: string;
  /** Keep cache of patched server jars here (shared between runs). */
  patchCacheDir?: string | null;
  /** Also write events to <runDir>/events.ndjson. */
  eventsFile?: boolean;
  signal?: AbortSignal;
  /** Run only the prepared cell with this key. */
  cell?: string;
}

export function readPrepared(runDir: string): PreparedRun {
  return JSON.parse(readFileSync(join(runDir, "prepared.json"), "utf8"));
}

function pickMode(cell: PreparedCell, mode: ExecuteOptions["mode"]): ServerMode {
  if (mode === "local" || mode === "docker" || mode === "sandbox") return mode;
  if (findJava(cell.javaMajor, true)) return "local";
  if (dockerAvailable()) return "docker";
  if (findJava(cell.javaMajor)) return "local";
  throw new Error(`Java ${cell.javaMajor}+ is not installed and Docker is not available`);
}

const sdkPath = join(dirname(fileURLToPath(import.meta.url)), "sdk.js");

export async function loadTests(runDir: string, prepared: PreparedRun, filter?: string): Promise<{ tests: TestDef[]; errors: { file: string; error: string }[] }> {
  const testsDir = join(runDir, prepared.testsDir);
  const tests: TestDef[] = [];
  const errors: { file: string; error: string }[] = [];
  const jiti = createJiti(import.meta.url, { alias: { "@hopperci/core/test": sdkPath }, moduleCache: false, fsCache: false });
  for (const file of prepared.testFiles) {
    try {
      if (/\.ya?ml$/.test(file)) tests.push(...loadTestFile(testsDir, file));
      else {
        drainRegistry();
        drainHooks();
        await jiti.import(join(testsDir, file));
        const hooks = drainHooks();
        const all = (fns: Hook[]) => (fns.length ? async (ctx: TestContext) => { for (const fn of fns) await fn(buildArgs(ctx)); } : undefined);
        const before = all(hooks.beforeEach);
        const after = all(hooks.afterEach);
        const beforeAll = all(hooks.beforeAll);
        const afterAll = all(hooks.afterAll);
        const fileHooks: FileHooks | undefined = beforeAll || afterAll
          ? { beforeAll: beforeAll && hookDef(file, "beforeAll", beforeAll), afterAll: afterAll && hookDef(file, "afterAll", afterAll) }
          : undefined;
        for (const r of drainRegistry()) {
          tests.push({
            file,
            name: r.name,
            players: r.options.players ?? [],
            op: r.options.op ?? [],
            permissions: r.options.permissions ?? {},
            events: r.options.events ?? [],
            timeoutMs: r.options.timeout !== undefined ? parseDuration(r.options.timeout, 5000) : undefined,
            run: withHooks((ctx) => r.fn(buildArgs(ctx)), before, after),
            fileHooks,
          });
        }
      }
    } catch (e) {
      errors.push({ file, error: errorMessage(e) });
    }
  }
  const f = filter?.toLowerCase();
  return { tests: f ? tests.filter((t) => t.name.toLowerCase().includes(f) || t.file.toLowerCase().includes(f)) : tests, errors };
}

/** Boot every prepared cell and run all tests against it. Needs no network. */
export async function executeRun(runDir: string, opts: ExecuteOptions = {}): Promise<RunResult> {
  const prepared = readPrepared(runDir);
  if (opts.cell) {
    const only = prepared.cells.filter((c) => c.key === opts.cell);
    if (!only.length) throw new Error(`no prepared cell "${opts.cell}" (have: ${prepared.cells.map((c) => c.key).join(", ")})`);
    prepared.cells = only;
  }
  const emitFile = opts.eventsFile ? join(runDir, "events.ndjson") : null;
  const emit = (e: RunEvent) => {
    opts.onEvent?.(e);
    if (emitFile) appendFileSync(emitFile, JSON.stringify(e) + "\n");
  };
  const startedAt = new Date();
  const { tests, errors } = await loadTests(runDir, prepared, opts.filter);
  emit({ type: "run:start", id: prepared.id, cells: prepared.cells.map((c) => c.key), tests: tests.length + errors.length });

  const cells: CellResult[] = [];
  let coverage: CoverageCollector | null = null;
  if (prepared.plugin && prepared.cells[0]) {
    try {
      coverage = new CoverageCollector(readPluginMeta(join(runDir, prepared.cells[0].serverDir, "plugins", prepared.plugin.file)));
    } catch {
      coverage = null;
    }
  }
  for (const cell of prepared.cells) {
    if (opts.signal?.aborted) break;
    cells.push(await runCell(runDir, prepared, cell, tests, errors, opts, emit, coverage));
  }

  const summary = emptySummary();
  for (const c of cells) for (const t of c.tests) summary[t.status]++;
  summary.durationMs = Date.now() - startedAt.getTime();
  const status: Status = cells.some((c) => c.status === "errored") ? "errored" : cells.some((c) => c.status === "failed") ? "failed" : cells.length ? "passed" : "skipped";
  const result: RunResult = {
    id: prepared.id,
    project: prepared.project,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    status,
    plugin: prepared.plugin,
    cells,
    summary,
    ...(coverage ? { coverage: coverage.result() } : {}),
  };
  await closeBrowser();
  writeFileSync(join(runDir, "result.json"), JSON.stringify(result, null, 2));
  emit({ type: "run:end", status, summary });
  return result;
}

async function runCell(
  runDir: string,
  prepared: PreparedRun,
  cell: PreparedCell,
  tests: TestDef[],
  loadErrors: { file: string; error: string }[],
  opts: ExecuteOptions,
  emit: (e: RunEvent) => void,
  coverage: CoverageCollector | null = null,
): Promise<CellResult> {
  const t0 = Date.now();
  const logFile = join("cells", cell.key, "server.log");
  mkdirSync(join(runDir, "cells", cell.key), { recursive: true });
  const result: CellResult = {
    key: cell.key,
    platform: cell.platform,
    version: cell.version,
    serverBuild: cell.build,
    status: "passed",
    bootMs: 0,
    durationMs: 0,
    error: null,
    tests: loadErrors.map((e) => ({ file: e.file, name: e.file, status: "errored" as Status, durationMs: 0, error: e.error, steps: [], timeline: [] })),
    pluginErrors: [],
    watchdog: [],
    ...(cell.compat ? { compat: cell.compat } : {}),
    logFile,
  };
  emit({ type: "cell:start", cell: cell.key });

  const pluginName = prepared.plugin?.name ?? null;
  const ignore = prepared.ignoreLogs.map((r) => new RegExp(r));
  const cellLogs: LogEntry[] = [];
  const watchdog: string[] = [];
  let current: TestContext | null = null;
  let live: { booted: BootedCell; samplers: Map<string, MetricsSampler>; camera?: CameraController | null } | null = null;
  const samples = new Map<string, PerfSample[]>();

  const dirs = [...(cell.network ? cell.network.servers.map((s) => s.serverDir) : [cell.serverDir]), ...(cell.network ? [cell.network.proxy.dir] : [])];
  const pristine = (d: string) => join(runDir, "cells", cell.key, ".pristine", d.replace(/[\\/]/g, "_"));
  if (prepared.isolation === "file") for (const d of dirs) cpSync(join(runDir, d), pristine(d), { recursive: true });

  const boot = async () => {
    const booted = await bootCell(runDir, prepared, cell, {
      mode: opts.mode,
      patchCacheDir: opts.patchCacheDir,
      onLine: (line, server) => {
        emit({ type: "server:line", cell: cell.key, line: cell.network ? `[${server}] ${line}` : line });
        if (/has not responded for \d+ seconds|server has stopped responding/i.test(line)) {
          watchdog.push((cell.network ? `${server}: ` : "") + line.replace(/^\[[^\]]*\]\s*/, ""));
          current?.record({ kind: "log", level: "WATCHDOG", message: line, thrown: null, plugin: null });
        }
      },
    });
    live = { booted, samplers: new Map() };
    for (const b of booted.backends) {
      b.client.on("log", (l: HarnessLog) => {
        if (ignore.some((r) => r.test(l.message) || r.test(l.thrown ?? ""))) return;
        if (l.thrown && (prepared.failOnPluginErrors === "all" || (pluginName && l.plugin === pluginName))) cellLogs.push({ ...l });
        current?.onLog(l);
      });
      b.client.on("event", (e: HarnessEvent) => current?.onEvent(e));
      const ping = await b.client.call<{ plugins: { name: string; enabled: boolean }[] }>("ping");
      if (prepared.world === "flat") {
        await b.client.call("console", { command: `setworldspawn 0 ${flatSurfaceY(cell.version)} 0` }).catch(() => {});
        await b.client.call("console", { command: "gamerule spawnRadius 0" }).catch(() => {});
      }
      const wantsPlugin = !cell.network || (prepared.networkPlugin?.[b.name] ?? true);
      const disabled = ping.plugins.filter((x) => !x.enabled).map((x) => x.name);
      const missing = pluginName && wantsPlugin && !ping.plugins.some((x) => x.name === pluginName) ? [pluginName] : [];
      if (disabled.length || missing.length) {
        const why = explainBootFailure(readLogSafe(join(runDir, b.logFile)), cell.version);
        throw new Error(`${cell.network ? `${b.name}: ` : ""}${[...missing, ...disabled].join(", ")} did not enable.${why ? " " + why : ""}\nLast server output:\n${b.server.lastLines(30)}`);
      }
      const sampler = new MetricsSampler(b.client, 2000);
      await sampler.start();
      live.samplers.set(b.name, sampler);
    }
    if (prepared.screenshots !== "off" || prepared.video !== "off") {
      live.camera = await startCamera({
        version: prepared.camera?.[cell.key],
        cacheDir: process.env.HOPPER_CACHE ?? DEFAULT_CACHE,
        workDir: join(runDir, "cells", cell.key, "camera"),
        connect: booted.connect,
        backends: booted.backends.map((b) => ({ name: b.name, client: b.client })),
        proxyCommand: booted.proxy ? (cmd) => booted.proxy!.server.command(cmd) : null,
        log: (line) => emit({ type: "server:line", cell: cell.key, line: `[camera] ${line}` }),
      });
    }
  };
  const shutdown = async () => {
    if (!live) return;
    const l = live;
    live = null;
    for (const [name, sampler] of l.samplers) samples.set(name, [...(samples.get(name) ?? []), ...sampler.stop()]);
    if (coverage) for (const b of l.booted.backends) await coverage.collect(b.client).catch(() => {});
    await l.camera?.stop().catch(() => {});
    const svc = await l.booted.stop().catch(() => []);
    if (svc.length) result.services = [...(result.services ?? []), ...svc];
  };

  try {
    await boot();
    result.bootMs = Date.now() - t0;
    emit({ type: "cell:booted", cell: cell.key, bootMs: result.bootMs });

    const makeCtx = (def: TestDef) => {
      const booted: BootedCell = (live as any).booted;
      const ctx = new TestContext(booted.client, booted.connect.host, booted.connect.port, cell.botVersion, def.timeoutMs ?? prepared.timeoutMs);
      ctx.testsDir = join(runDir, prepared.testsDir);
      ctx.services = booted.services;
      ctx.serviceSpecs = prepared.services;
      for (const b of booted.backends) ctx.servers.set(b.name, b.client);
      ctx.defaultServer = booted.defaultName;
      ctx.bedrockPort = (booted.server as ServerProcess & { bedrockPort?: number }).bedrockPort ?? 0;
      ctx.screenshots = prepared.screenshots === "off" && prepared.video === "off" ? null : { dir: join(runDir, "cells", cell.key, "shots"), runDir };
      ctx.shotMode = prepared.screenshots;
      ctx.camera = (live as any)?.camera ?? null;
      ctx.videoMode = prepared.video;
      ctx.lifecycle = makeLifecycle({ backends: booted.backends, defaultName: booted.defaultName, pluginFile: prepared.plugin?.file ?? null, pluginName, runDir, upgrades: prepared.upgrades ?? {} });
      return ctx;
    };
    const report = (tr: TestResult) => {
      result.tests.push(tr);
      emit({ type: "test:end", cell: cell.key, file: tr.file, name: tr.name, status: tr.status, error: tr.error, durationMs: tr.durationMs });
    };
    const fileHooks = new FileHookTracker(async (hook) => {
      const ctx = makeCtx(hook);
      current = ctx;
      try {
        const tr = await runTest(ctx, hook, pluginName, prepared.failOnPluginErrors, ignore);
        if (tr.status !== "passed") report(tr);
        return tr;
      } finally {
        current = null;
      }
    });

    let lastFile: string | null = null;
    for (const def of tests) {
      if (opts.signal?.aborted) break;
      if (lastFile !== null && def.file !== lastFile) await fileHooks.leave();
      if (prepared.isolation === "file" && lastFile !== null && def.file !== lastFile) {
        await shutdown();
        for (const d of dirs) {
          rmSync(join(runDir, d), { recursive: true, force: true });
          cpSync(pristine(d), join(runDir, d), { recursive: true });
        }
        await boot();
      }
      lastFile = def.file;
      const booted: BootedCell = (live as any).booted;
      const { skip } = await fileHooks.enter(def);
      if (skip) {
        emit({ type: "test:start", cell: cell.key, file: def.file, name: def.name });
        report(skippedResult(def, skip));
        continue;
      }
      emit({ type: "test:start", cell: cell.key, file: def.file, name: def.name });
      const maxAttempts = 1 + (def.retries ?? prepared.retries ?? 0);
      const earlier: TestResult[] = [];
      let tr!: TestResult;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const ctx = makeCtx(def);
        current = ctx;
        const named = def.rename && (def.uniqueNames ?? prepared.uniqueNames) ? def.rename(uniqueNamesFor(def.players)) : def;
        if (coverage) for (const b of booted.backends) await b.client.call("coverage", { reset: true }).catch(() => {});
        tr = await runTest(ctx, named, pluginName, prepared.failOnPluginErrors, ignore);
        if (coverage) for (const b of booted.backends) await coverage.collect(b.client, def.name).catch(() => {});
        current = null;
        if (cell.network) tr.server = booted.defaultName;
        if (tr.status === "passed" || attempt === maxAttempts) break;
        earlier.push(tr);
        emit({ type: "server:line", cell: cell.key, line: `retrying "${def.name}" (attempt ${attempt + 1} of ${maxAttempts}): ${tr.error ?? ""}` });
      }
      if (earlier.length) {
        tr.attempts = earlier.length + 1;
        tr.flaky = tr.status === "passed";
        const prev = earlier.flatMap((e, i) => e.steps.map((st) => ({ ...st, label: `attempt ${i + 1}: ${st.label}` })));
        tr.steps = [...prev, ...tr.steps].map((st, i) => ({ ...st, index: i }));
        tr.timeline = [
          ...earlier.flatMap((e, i) => [
            ...e.timeline,
            { t: e.durationMs, tick: null, kind: "action" as const, player: null, text: `attempt ${i + 1} failed: ${e.error ?? ""}` },
          ]),
          ...tr.timeline,
        ];
        tr.screenshots = [...earlier.flatMap((e) => e.screenshots ?? []), ...(tr.screenshots ?? [])];
      }
      if (watchdog.length && prepared.failOnWatchdog && tr.status === "passed") {
        tr.status = "failed";
        tr.error = `server main thread stalled: ${watchdog[0]}`;
      }
      result.watchdog.push(...watchdog.splice(0));
      report(tr);
      const crashed = booted.backends.find((b) => b.server.exited) ?? (booted.proxy?.server.exited ? { name: "proxy", server: booted.proxy.server } : null);
      if (crashed) throw new Error(`${cell.network ? crashed.name : "server"} crashed during "${def.name}"\n${crashed.server.lastLines(30)}`);
    }
    await fileHooks.leave();
    result.pluginErrors = cellLogs;
  } catch (e) {
    result.status = "errored";
    result.error = errorMessage(e);
  } finally {
    await shutdown();
    const defName = cell.network?.default ?? "server";
    result.metrics = samples.get(defName) ?? [];
    result.metricsSummary = summarize(result.metrics);
    if (cell.network) {
      result.servers = [
        ...cell.network.servers.map((s) => ({ name: s.name, role: "backend" as const, platform: cell.platform, version: cell.version, logFile: join("cells", cell.key, "servers", `${s.name}.log`), metricsSummary: summarize(samples.get(s.name) ?? []) })),
        { name: "proxy", role: "proxy" as const, platform: cell.network.proxy.platform ?? "velocity", version: cell.network.proxy.version, logFile: join("cells", cell.key, "proxy.log") },
      ];
      result.logFile = join("cells", cell.key, "servers", `${defName}.log`);
    }
  }
  if (result.status !== "errored") {
    result.status = result.tests.some((t) => t.status === "errored") ? "errored" : result.tests.some((t) => t.status === "failed") ? "failed" : "passed";
  }
  result.durationMs = Date.now() - t0;
  emit({ type: "cell:end", cell: cell.key, status: result.status, error: result.error });
  return result;
}

export interface BootedCell {
  server: ServerProcess;
  client: HarnessClient;
  connect: { host: string; port: number };
  backends: { name: string; server: ServerProcess; client: HarnessClient; logFile: string }[];
  proxy: { server: ServerProcess; logFile: string } | null;
  defaultName: string;
  stop: () => Promise<{ name: string; image: string; logFile: string }[]>;
  services?: Record<string, { host: string; port: number }>;
}

/** Start services, the server (or every backend of a network plus the proxy) and connect to the harnesses. */
export async function bootCell(
  runDir: string,
  prepared: PreparedRun,
  cell: PreparedCell,
  opts: { mode?: ServerMode | "auto"; patchCacheDir?: string | null; onLine?: (line: string, server: string) => void; sandbox?: SandboxLimits },
  onStarted?: (s: ServerProcess) => void,
): Promise<BootedCell> {
  const cellDir = join(runDir, "cells", cell.key);
  mkdirSync(cellDir, { recursive: true });
  const mode = pickMode(cell, opts.mode ?? "auto");
  const specs = prepared.services ?? [];
  const services = new ServiceSet(specs, join(cellDir, "services"));
  const started: { server: ServerProcess; client?: HarnessClient }[] = [];
  let network: string | null = null;
  const cleanupNetwork = () => {
    if (!network) return;
    if (opts.sandbox?.attach) spawnSync("docker", ["network", "disconnect", "-f", network, opts.sandbox.attach]);
    spawnSync("docker", ["network", "rm", network]);
    network = null;
  };
  const stopAll = async () => {
    for (const s of [...started].reverse()) {
      s.client?.close();
      await s.server.stop().catch(() => {});
    }
    const svc = services.stop(runDir);
    cleanupNetwork();
    return svc;
  };

  try {
    const needNetwork = mode === "sandbox" && (specs.length > 0 || !!cell.network);
    let addresses = servicesFromEnv(specs);
    const fromEnv = specs.length > 0 && addresses !== null;
    if (needNetwork && !fromEnv) {
      network = `hopper-sbx-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const r = spawnSync("docker", ["network", "create", "--internal", network], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`could not create sandbox network: ${r.stderr}`);
      if (opts.sandbox?.attach) spawnSync("docker", ["network", "connect", network, opts.sandbox.attach]);
    }
    if (!addresses) {
      await services.start(network);
      addresses = services.addresses;
    }
    const sandbox = { ...opts.sandbox, ...(network ? { network } : {}) };
    const list = cell.network ? cell.network.servers : [{ name: "server", serverDir: cell.serverDir }];
    const backends: BootedCell["backends"] = [];
    for (const b of list) {
      renderTemplates(join(runDir, b.serverDir), addresses);
      const logFile = cell.network ? join("cells", cell.key, "servers", `${b.name}.log`) : join("cells", cell.key, "server.log");
      const server = new ServerProcess({
        serverDir: join(runDir, b.serverDir),
        javaMajor: cell.javaMajor,
        memory: prepared.memory,
        mode,
        logFile: join(runDir, logFile),
        patchCacheDir: opts.patchCacheDir ?? null,
        cacheKey: cell.build ? `${cell.platform}-${cell.build}` : cell.key,
        version: cell.version,
        sandbox,
      });
      if (opts.onLine) server.on("line", (l: string) => opts.onLine!(l, b.name));
      if (b.name === (cell.network?.default ?? "server")) onStarted?.(server);
      const entry: { server: ServerProcess; client?: HarnessClient } = { server };
      started.push(entry);
      if (prepared.bedrock && (mode === "sandbox" || process.env.HOPPER_SANDBOX === "1")) {
        throw new Error("Bedrock players need internet access: Geyser fetches Mojang's login keys (client.discovery.minecraft-services.net) for every Bedrock login, and the sandbox has no network. Run Bedrock tests without --sandbox.");
      }
      if (prepared.bedrock) (server as ServerProcess & { bedrockPort?: number }).bedrockPort = await assignBedrockPort(join(runDir, b.serverDir), mode === "sandbox");
      await server.start();
      const client = new HarnessClient(server.harnessPort, server.host);
      entry.client = client;
      try {
        await client.connect(180_000, () => !server.exited);
        await client.waitReady(180_000);
      } catch (e) {
        const why = explainBootFailure(readLogSafe(join(runDir, logFile)), cell.version);
        throw new Error(`${cell.network ? `${b.name}: ` : ""}${why ?? errorMessage(e)}\n${server.lastLines(30)}`);
      }
      backends.push({ name: b.name, server, client, logFile });
    }

    let proxy: BootedCell["proxy"] = null;
    let connect = { host: backends[0].server.host, port: backends[0].server.port };
    if (cell.network) {
      const net = cell.network;
      const proxyDir = join(runDir, net.proxy.dir);
      const proxyMode = pickMode({ ...cell, javaMajor: net.proxy.javaMajor }, opts.mode ?? "auto");
      const effectiveMode = mode === "sandbox" ? "sandbox" : proxyMode === "sandbox" ? "docker" : proxyMode;
      const port = effectiveMode === "sandbox" ? 25577 : await freePort();
      const bind = effectiveMode === "sandbox" ? "0.0.0.0:25577" : `127.0.0.1:${port}`;
      const proxyServers = backends.map((b) => ({ name: b.name, address: `${b.server.host}:${b.server.port}` }));
      if ((net.proxy.platform ?? "velocity") === "velocity") {
        const base = readFileSync(join(proxyDir, "velocity.base.toml"), "utf8");
        writeFileSync(join(proxyDir, "velocity.toml"), renderVelocityConfig(base, { bind, default: net.default, forwarding: net.forwarding, servers: proxyServers }));
      } else {
        const base = join(proxyDir, "config.base.yml");
        writeFileSync(join(proxyDir, "config.yml"), renderBungeeConfig({ bind, default: net.default, servers: proxyServers, base: existsSync(base) ? readFileSync(base, "utf8") : undefined }));
      }
      const logFile = join("cells", cell.key, "proxy.log");
      const server = new ServerProcess({
        serverDir: proxyDir,
        javaMajor: net.proxy.javaMajor,
        memory: "512M",
        mode: effectiveMode,
        logFile: join(runDir, logFile),
        patchCacheDir: null,
        cacheKey: `${net.proxy.platform ?? "velocity"}-${net.proxy.build}`,
        version: net.proxy.version,
        sandbox,
        proxyPort: port,
      });
      if (opts.onLine) server.on("line", (l: string) => opts.onLine!(l, "proxy"));
      started.push({ server });
      await server.start();
      await server.waitDone(120_000);
      proxy = { server, logFile };
      connect = { host: server.host, port };
    }
    const def = backends.find((b) => b.name === (cell.network?.default ?? "server"))!;
    return { server: def.server, client: def.client, connect, backends, proxy, defaultName: def.name, stop: stopAll, services: fromEnv ? addresses : services.reachable };
  } catch (e) {
    await stopAll();
    throw e;
  }
}

function readLogSafe(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function stepPlayer(ctx: TestContext, label: string) {
  const all = [...ctx.players.values()];
  return all.find((p) => new RegExp(`\\b${p.name}\\b`).test(label)) ?? all[0];
}

async function captureStep(ctx: TestContext, def: TestDef, tr: TestResult, step: StepResult) {
  if (!ctx.screenshots) return;
  const who = stepPlayer(ctx, step.label);
  if (!who?.connected) return;
  const file = join(ctx.screenshots.dir, `${slug(def.name)}-${step.index}.png`);
  let source: "client" | "renderer" | null = null;
  if (ctx.camera) {
    if (ctx.camera.following !== who.name) await ctx.camera.follow(who.name);
    if (ctx.camera.following === who.name && (await ctx.camera.capture(file))) source = "client";
  }
  if (!source && (await captureView(who.bot, file).catch((e) => (process.stderr.write(`screenshot failed: ${errorMessage(e)}\n`), false)))) source = "renderer";
  if (!source) return;
  const shot = { step: step.index, player: who.name, file: relative(ctx.screenshots.runDir, file), caption: `${who.name} at: ${step.label}`, source };
  tr.screenshots = [...(tr.screenshots ?? []).filter((x) => x.step !== step.index), shot];
}

async function startMedia(ctx: TestContext, def: TestDef, tr: TestResult) {
  if (!ctx.screenshots) return;
  if (ctx.shotMode === "steps") ctx.onStepDone = (s) => captureStep(ctx, def, tr, s);
  const cam = ctx.camera;
  if (!cam || !ctx.players.size) return;
  await cam.follow([...ctx.players.keys()][0]);
  if (ctx.videoMode !== "off") cam.startVideo(join(ctx.screenshots.dir, `${slug(def.name)}.mp4`));
}

async function stopMedia(ctx: TestContext, def: TestDef, tr: TestResult) {
  ctx.onStepDone = null;
  const cam = ctx.camera;
  if (!cam || !ctx.screenshots || ctx.videoMode === "off" || !cam.videoStartedAt) return;
  await cam.stopVideo();
  const file = join(ctx.screenshots.dir, `${slug(def.name)}.mp4`);
  const keep = ctx.videoMode === "all" || tr.status !== "passed";
  if (!keep) {
    rmSync(file, { force: true });
  } else if (existsSync(file)) {
    tr.video = { file: relative(ctx.screenshots.runDir, file), caption: `${def.name} as ${cam.following ?? "the first player"} saw it`, offsetMs: cam.videoStartedAt - ctx.started };
  }
  cam.videoStartedAt = 0;
}

export async function runTest(ctx: TestContext, def: TestDef, pluginName: string | null, failOnPluginErrors: boolean | "all", ignore: RegExp[] = []): Promise<TestResult> {
  const t0 = Date.now();
  const tr: TestResult = { file: def.file, name: def.name, status: "passed", durationMs: 0, error: null, steps: [], timeline: ctx.timeline };
  ctx.pluginName = pluginName;
  try {
    const clients = ctx.servers.size ? [...ctx.servers.values()] : [ctx.harness];
    for (const c of clients) await c.call("unsubscribeAll");
    if (def.events.length) {
      const missing = new Set(def.events);
      for (const c of clients) {
        const r = await c.call<{ subscribed: string[]; missing: string[] }>("subscribe", { events: def.events });
        for (const e of def.events) if (!r.missing.includes(e)) missing.delete(e);
      }
      if (missing.size) throw new Error(`unknown event class: ${[...missing].join(", ")}`);
    }
    for (const name of def.players) await ctx.step(`${name} joins`, "action", () => ctx.addPlayer(name));
    await startMedia(ctx, def, tr);
    for (const name of def.op) await (await ctx.server.hp(name)).call("setOp", { player: name, value: true });
    for (const [name, nodes] of Object.entries(def.permissions)) for (const node of nodes) await (await ctx.server.hp(name)).call("setPermission", { player: name, node, value: true });
    ctx.mark = Date.now();
    await def.run(ctx);
    // Errors logged at the very end of a test still belong to it.
    await sleep(150);
  } catch (e) {
    tr.status = ctx.steps.some((s) => s.status === "failed") ? "failed" : "errored";
    tr.error = errorMessage(e);
  }
  if (tr.status === "failed" && ctx.screenshots && ctx.shotMode !== "off" && ctx.players.size) {
    const failed = ctx.steps.find((st) => st.status === "failed");
    if (failed) await captureStep(ctx, def, tr, failed);
  }
  await stopMedia(ctx, def, tr);
  if (tr.status === "passed" && (failOnPluginErrors === "all" || (failOnPluginErrors && pluginName))) {
    const errs = ctx.logs.filter((x) => x.l.thrown && (failOnPluginErrors === "all" || x.l.plugin === pluginName) && !ignore.some((r) => r.test(x.l.message) || r.test(x.l.thrown ?? "")));
    if (errs.length) {
      const who = errs[0].l.plugin ?? "the server";
      tr.status = "failed";
      tr.error = `${who} logged ${errs.length > 1 ? `${errs.length} errors, first` : "an error"}: ${errs[0].l.message}\n${(errs[0].l.thrown ?? "").split("\n").slice(0, 6).join("\n")}`;
    }
  }
  // Clean up: reset player state while they are still online, then disconnect.
  for (const c of ctx.servers.size ? [...ctx.servers.values()] : [ctx.harness]) await c.call("reset", { players: [...ctx.players.keys()] }).catch(() => {});
  for (const p of ctx.players.values()) await p.leave().catch(() => {});
  tr.steps = ctx.steps;
  if (ctx.perf) tr.perf = ctx.perf;
  Object.assign(tr, ctx.robust);
  tr.durationMs = Date.now() - t0;
  return tr;
}

