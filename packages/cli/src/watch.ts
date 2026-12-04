import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";
import pc from "picocolors";
import {
  DEFAULT_CACHE,
  FileHookTracker,
  HarnessClient,
  TestContext,
  bootCell,
  listTestFiles,
  loadProject,
  loadTests,
  prepareRun,
  runTest,
  skippedResult,
  uniqueNamesFor,
  type BootedCell,
  type PreparedCell,
  type PreparedRun,
  type Project,
  type TestDef,
  type TestResult,
} from "@hopperci/core";
import { pinSpawn } from "./record.js";

type Values = {
  version?: string[];
  platform?: string[];
  config?: string;
  screenshots?: string;
  filter?: string;
  docker?: boolean;
  local?: boolean;
  sandbox?: boolean;
  "no-build"?: boolean;
  "all-cells"?: boolean;
  "build-on-change"?: boolean;
  reload?: boolean;
  verbose?: boolean;
};

interface Live {
  cell: PreparedCell;
  booted: BootedCell;
  current: TestContext | null;
}

const square = (s: string) => (s === "passed" ? pc.green("■") : s === "failed" ? pc.red("■") : s === "errored" ? pc.magenta("■") : pc.gray("■"));
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function snapshot(dir: string, filter: (p: string) => boolean = () => true): Map<string, number> {
  const out = new Map<string, number>();
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const f of readdirSync(d)) {
      if (f.startsWith(".") || f === "build" || f === "node_modules" || f === "target") continue;
      const p = join(d, f);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (filter(p)) out.set(p, st.mtimeMs * 1e3 + st.size);
    }
  };
  walk(dir);
  return out;
}

function changed(a: Map<string, number>, b: Map<string, number>): string[] {
  const out: string[] = [];
  for (const [k, v] of b) if (a.get(k) !== v) out.push(k);
  for (const k of a.keys()) if (!b.has(k)) out.push(k);
  return out;
}

/** Wait until a file stops changing size, so a jar still being written is not picked up half done. */
async function settled(path: string) {
  let last = -1;
  for (let i = 0; i < 40; i++) {
    const size = existsSync(path) ? statSync(path).size : -1;
    if (size > 0 && size === last) return;
    last = size;
    await sleep(150);
  }
}

export async function runWatch(dir: string, values: Values): Promise<number> {
  const load = () => {
    const p = loadProject(dir, { versions: values.version, platforms: values.platform, configFile: values.config });
    return values.screenshots ? { ...p, screenshots: values.screenshots as typeof p.screenshots } : p;
  };
  let project: Project = load();
  const build = () => {
    if (!project.build) return true;
    process.stdout.write(pc.dim(`  $ ${project.build}\n`));
    const r = spawnSync(project.build, { cwd: dir, shell: true, stdio: ["ignore", "ignore", "inherit"] });
    if (r.status !== 0) console.log(pc.red(`  build failed (exit ${r.status}); keeping the running jar`));
    return r.status === 0;
  };
  if (!values["no-build"]) build();
  project = load();
  const scoped: Project = values["all-cells"] ? project : { ...project, platforms: [project.platforms[0]], versions: [project.versions[0]] };

  const runDir = join(dir, ".hopper", "watch");
  rmSync(runDir, { recursive: true, force: true });
  console.log(`${pc.bold("hopper watch")}  ${pc.dim(project.name)}`);
  const t0 = Date.now();
  const { prepared } = await prepareRun(scoped, { runDir, readOnlyLock: true, onProgress: (m) => process.stdout.isTTY && process.stdout.write(`\x1b[2K\r${pc.dim("  " + m.slice(0, 70))}`) });
  if (process.stdout.isTTY) clearLine();

  const mode = values.sandbox ? "sandbox" : values.docker ? "docker" : values.local ? "local" : "auto";
  const pluginName = prepared.plugin?.name ?? null;
  const ignore = prepared.ignoreLogs.map((r) => new RegExp(r));
  const jarName = project.pluginPath ? basename(project.pluginPath) : null;

  const attach = (live: Live) => {
    for (const b of live.booted.backends) {
      b.client.on("log", (l) => {
        if (!ignore.some((r) => r.test(l.message) || r.test(l.thrown ?? ""))) live.current?.onLog(l);
      });
      b.client.on("event", (e) => live.current?.onEvent(e));
    }
  };
  const boot = async (cell: PreparedCell): Promise<Live> => {
    const booted = await bootCell(runDir, prepared, cell, {
      mode,
      patchCacheDir: join(DEFAULT_CACHE, "patched"),
      onLine: values.verbose ? (line, server) => console.log(pc.dim(`      | ${cell.network ? `[${server}] ` : ""}${line}`)) : undefined,
    });
    const live: Live = { cell, booted, current: null };
    attach(live);
    await pinSpawn(booted, prepared);
    return live;
  };

  let lives: Live[] = [];
  for (const cell of prepared.cells) {
    status(`booting ${cell.key}`);
    lives.push(await boot(cell));
  }
  const bootedIn = Date.now() - t0;
  console.log(pc.dim(`  ${prepared.cells.map((c) => c.key).join(", ")} ready in ${secs(bootedIn)}`));

  let last: { file: string; name: string; cell: string; status: string; error: string | null; ms: number }[] = [];
  let lastRun = "";
  let busy = false;
  let queued: { all: boolean; files: Set<string> } | null = null;

  function clearLine() {
    if (process.stdout.isTTY) process.stdout.write("\x1b[2K\r");
  }
  function status(text: string) {
    if (!process.stdout.isTTY) return;
    process.stdout.write(`\x1b[2K\r${pc.dim(text)}`);
  }
  const idle = () => {
    const p = last.filter((r) => r.status === "passed").length;
    const f = last.length - p;
    status(`watching ${jarName ?? "tests"} and ${relative(dir, project.testsDir) || "."} · ${p} passed${f ? ` · ${f} not passed` : ""}${lastRun ? ` · ${lastRun}` : ""} · r rerun · q quit`);
  };

  const syncTests = () => {
    const dest = join(runDir, prepared.testsDir);
    rmSync(dest, { recursive: true, force: true });
    if (existsSync(project.testsDir)) cpSync(project.testsDir, dest, { recursive: true });
    else mkdirSync(dest, { recursive: true });
  };

  const runTests = async (only: Set<string> | null) => {
    syncTests();
    const files = listTestFiles(join(runDir, prepared.testsDir)).filter((f) => !only || only.has(f));
    const scope: PreparedRun = { ...prepared, testFiles: files };
    const { tests, errors } = await loadTests(runDir, scope, values.filter);
    const start = Date.now();
    const results: typeof last = errors.flatMap((e) => lives.map((l) => ({ file: e.file, name: e.file, cell: l.cell.key, status: "errored", error: e.error, ms: 0 })));
    clearLine();
    console.log(pc.bold(`\n  ${only ? `${files.length} changed file${files.length === 1 ? "" : "s"}` : "all tests"}`) + pc.dim(`  ${new Date().toLocaleTimeString("en-GB")}`));
    for (const e of errors) console.log(`    ${square("errored")} ${e.file} ${pc.dim(e.error.split("\n")[0])}`);
    for (const live of lives) {
      const label = lives.length > 1 ? pc.dim(`[${live.cell.key}] `) : "";
      const show = (tr: TestResult) => {
        results.push({ file: tr.file, name: tr.name, cell: live.cell.key, status: tr.status, error: tr.error, ms: tr.durationMs });
        console.log(`    ${square(tr.status)} ${label}${tr.name.padEnd(48).slice(0, 48)} ${pc.dim(secs(tr.durationMs))}`);
        if (tr.status !== "passed" && tr.error) console.log(pc.dim(`      ${tr.error.split("\n").slice(0, 4).join("\n      ")}`));
      };
      const runOne = async (def: TestDef) => {
        const b = live.booted;
        const ctx = new TestContext(b.client, b.connect.host, b.connect.port, live.cell.botVersion, def.timeoutMs ?? prepared.timeoutMs);
        ctx.testsDir = join(runDir, prepared.testsDir);
        for (const backend of b.backends) ctx.servers.set(backend.name, backend.client);
        ctx.defaultServer = b.defaultName;
        live.current = ctx;
        try {
          return await runTest(ctx, def, pluginName, prepared.failOnPluginErrors, ignore);
        } finally {
          live.current = null;
        }
      };
      const fileHooks = new FileHookTracker(async (hook) => {
        const tr = await runOne(hook);
        if (tr.status !== "passed") show(tr);
        return tr;
      });
      for (const def of tests) {
        if (stopping) return;
        const { skip } = await fileHooks.enter(def);
        if (skip) {
          show(skippedResult(def, skip));
          continue;
        }
        show(await runOne(def.rename && (def.uniqueNames ?? prepared.uniqueNames) ? def.rename(uniqueNamesFor(def.players)) : def));
      }
      await fileHooks.leave();
    }
    last = only ? [...last.filter((r) => !only.has(r.file)), ...results] : results;
    lastRun = `last run ${secs(Date.now() - start)}`;
  };

  const swapJar = async () => {
    project = load();
    if (!project.pluginPath || !existsSync(project.pluginPath)) return;
    await settled(project.pluginPath);
    const t = Date.now();
    const dirs = (cell: PreparedCell) => (cell.network ? cell.network.servers.filter((s) => prepared.networkPlugin?.[s.name] ?? true).map((s) => s.serverDir) : [cell.serverDir]);
    clearLine();
    if (values.reload) {
      for (const live of lives) {
        for (const d of dirs(live.cell)) copyFileSync(project.pluginPath, join(runDir, d, "plugins", jarName ?? basename(project.pluginPath)));
        for (const b of live.booted.backends) {
          const done = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("the server did not finish /reload within 120s")), 120_000);
            const onLine = (line: string) => {
              if (!/Reload complete/i.test(line)) return;
              clearTimeout(timer);
              b.server.off("line", onLine);
              resolve();
            };
            b.server.on("line", onLine);
          });
          b.client.close();
          b.server.command("reload confirm");
          await done;
          const fresh = new HarnessClient(b.server.harnessPort, b.server.host);
          await fresh.connect(120_000, () => !b.server.exited);
          await fresh.waitReady(120_000);
          b.client = fresh;
          if (b.name === live.booted.defaultName) live.booted.client = fresh;
        }
        attach(live);
      }
      console.log(pc.dim(`\n  reloaded ${basename(project.pluginPath)} in ${secs(Date.now() - t)}`));
      return;
    }
    const next: Live[] = [];
    for (const live of lives) {
      status(`restarting ${live.cell.key} with the new jar`);
      await live.booted.stop().catch(() => {});
      for (const d of dirs(live.cell)) {
        const plugins = join(runDir, d, "plugins");
        if (jarName && jarName !== basename(project.pluginPath)) rmSync(join(plugins, jarName), { force: true });
        copyFileSync(project.pluginPath, join(plugins, basename(project.pluginPath)));
      }
      next.push(await boot(live.cell));
    }
    lives = next;
    clearLine();
    console.log(pc.dim(`\n  restarted with ${basename(project.pluginPath)} in ${secs(Date.now() - t)} (first boot took ${secs(bootedIn)})`));
  };

  const schedule = (all: boolean, files: string[] = []) => {
    queued = queued ?? { all: false, files: new Set() };
    queued.all ||= all;
    for (const f of files) queued.files.add(f);
    void drain();
  };
  let jarChanged = false;
  const drain = async () => {
    if (busy) return;
    busy = true;
    try {
      while (queued || jarChanged) {
        if (jarChanged) {
          jarChanged = false;
          await swapJar();
          queued = { all: true, files: new Set() };
        }
        const q = queued!;
        queued = null;
        await runTests(q.all ? null : q.files);
      }
    } catch (e) {
      console.log(pc.red(`\n  ${(e as Error).message.split("\n").slice(0, 6).join("\n  ")}`));
    } finally {
      busy = false;
      idle();
    }
  };

  let stopping = false;
  let stopAt = 0;
  let stopped: Promise<void> | null = null;
  const stop = () => {
    if (stopping) {
      if (Date.now() - stopAt > 2000) process.exit(130);
      return stopped!;
    }
    stopping = true;
    stopAt = Date.now();
    clearLine();
    console.log(pc.dim("  stopping servers"));
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
    stopped = (async () => {
      for (const l of lives) await l.booted.stop().catch(() => {});
      rmSync(runDir, { recursive: true, force: true });
      process.exit(0);
    })();
    return stopped;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("unhandledRejection", (e) => {
    if (!stopping) console.log(pc.red(`\n  ${(e as Error)?.message ?? String(e)}`));
  });
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", (d) => {
      const k = d.toString();
      if (k === "q" || k === "\u0003") void stop();
      else if (k === "r") schedule(true);
    });
  }

  schedule(true);

  const testsFilter = (p: string) => /\.(ya?ml|test\.[mc]?[jt]s)$/.test(p) || /\.(mjs|js|ts)$/.test(p);
  let testsSnap = snapshot(project.testsDir, testsFilter);
  const jarDir = project.pluginPath ? join(project.pluginPath, "..") : null;
  const jarFilter = (p: string) => p.endsWith(".jar");
  let jarSnap = jarDir ? snapshot(jarDir, jarFilter) : new Map();
  const srcDir = ["src", "source"].map((d) => join(dir, d)).find((d) => existsSync(d)) ?? null;
  let srcSnap = values["build-on-change"] && srcDir ? snapshot(srcDir) : new Map();
  let building = false;

  for (;;) {
    await sleep(700);
    if (stopping) await new Promise(() => {});
    const t = snapshot(project.testsDir, testsFilter);
    const tc = changed(testsSnap, t);
    testsSnap = t;
    if (tc.length) {
      const rel = tc.map((p) => relative(project.testsDir, p)).filter((p) => /\.(ya?ml|test\.[mc]?[jt]s)$/.test(p) && existsSync(join(project.testsDir, p)));
      const helperChanged = tc.some((p) => !/\.(ya?ml|test\.[mc]?[jt]s)$/.test(p));
      schedule(helperChanged, rel);
    }
    if (jarDir) {
      const j = snapshot(jarDir, jarFilter);
      if (changed(jarSnap, j).length) {
        jarSnap = j;
        jarChanged = true;
        void drain();
      }
    }
    if (srcDir && values["build-on-change"] && !building) {
      const s = snapshot(srcDir);
      if (changed(srcSnap, s).length) {
        srcSnap = s;
        building = true;
        await sleep(400);
        clearLine();
        build();
        srcSnap = snapshot(srcDir);
        building = false;
      }
    }
  }
  return 0;
}
