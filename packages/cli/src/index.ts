#!/usr/bin/env node
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import pc from "picocolors";
import {
  ConfigError,
  DEFAULT_CACHE,
  executeRun,
  loadProject,
  prepareRun,
  readPluginMeta,
  type RunEvent,
  type RunResult,
  type Status,
} from "@hopperci/core";
import { dropServerFolders, pruneRuns } from "./prune.js";
import { cmdReport, parseReporters, writeReports } from "./reporting.js";
import { printRobust } from "./robust-report.js";
import { captureException, cmdTelemetry, isUsageError, noteUsage, reportable, telemetryNotice, trackCommand } from "./telemetry.js";

// dist/index.js sits one folder below package.json, in the repo and in the npm package.
const VERSION: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const block = (s: Status | "running") =>
  s === "passed" ? pc.green("■") : s === "failed" ? pc.red("■") : s === "errored" ? pc.magenta("■") : s === "running" ? pc.yellow("■") : pc.gray("■");
const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

const HELP = `${pc.bold("hopper")} ${pc.dim(VERSION)}  end-to-end tests for Minecraft plugins

  hopper doctor               check Docker, Java, camera tools and keys, and what falls back
  hopper init                 create hopper.yml and an example test
  hopper test [dir]           build, boot servers, run tests
      --version 1.21.4        override server.version (repeatable)
      --platform paper        override server.platform (repeatable)
      --config file           use another config file than hopper.yml
      --filter text           only tests whose name or file contains text
      --tests <folder>        read tests from this folder instead of tests: in hopper.yml
      --docker | --local      where servers run (default: local Java if found, else Docker)
      --sandbox               Docker on an internal network: no internet, read-only, resource limits
      --no-build              skip the build command
      --update-lock           re-resolve servers and plugins, rewrite hopper.lock
      --keep-servers          keep the server folders of this run (default: only results, logs and media)
      --verbose               print server output
      --json                  print the result as JSON
      --reporter junit[:file] write JUnit XML (also html[:file]; repeatable)
      --screenshots <mode>    failures, steps or off; overrides hopper.yml
      --video <mode>          failures, all or off; overrides hopper.yml
      --watch                 keep the server running, rerun tests when the jar or tests change
          --all-cells         watch every server in the matrix, not only the first
          --build-on-change   run build: when source files change
          --reload            reload the plugin instead of restarting the server
  hopper import <folder>      copy an existing server (or user@host:/path) and write hopper.yml and starter tests
      --out ./server          where the copy goes
      --proxy <src> --server name=<src>   import a proxy network server by server
  hopper report [runDir]      render a finished run: --format html|junit, --out file
  hopper record [name]        record a test while you play on the test server
  hopper generate "<goal>"    let the agent write tests (needs ANTHROPIC_API_KEY)
  hopper fuzz [dir]           run every plugin command with bad arguments, as op and as a plain player
      --commands pay,eco      only these commands     --rounds 25   argument sets per command
      --invariant "balance {player} => /^-/"            fail when a console check ever matches
  hopper triage [runDir] [--test name] [--cell key] [--no-rerun]   let the agent explain a failed test (needs ANTHROPIC_API_KEY)
  hopper telemetry [on|off|test]  show or change crash reports and usage counts
  hopper camera login         sign in the Minecraft account that takes in-game screenshots
  hopper camera status        show which account the camera uses
  hopper camera logout        remove the camera account
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const crash = async (e: unknown) => {
    if (reportable(e, (x) => x instanceof ConfigError)) await captureException(e, cmd, VERSION);
  };
  for (const ev of ["uncaughtException", "unhandledRejection"] as const) {
    process.on(ev, async (e) => {
      console.error(pc.red(e instanceof Error ? (e.stack ?? e.message) : String(e)));
      await crash(e);
      process.exit(2);
    });
  }
  const tracked = !!cmd && !["telemetry", "help", "--help", "--version", "-v"].includes(cmd);
  if (tracked) telemetryNotice();
  const started = Date.now();
  const finish = async (code: number): Promise<never> => {
    if (tracked) await trackCommand(cmd, started, code, VERSION);
    process.exit(code);
  };
  try {
    switch (cmd) {
      case "test":
        return finish(await cmdTest(rest));
      case "doctor":
        return finish(await (await import("./doctor.js")).cmdDoctor());
      case "init":
        cmdInit(rest);
        return finish(0);
      case "generate":
        return finish(await cmdGenerate(rest));
      case "triage":
        return finish(await (await import("@hopperci/agent")).cliTriage(rest));
      case "fuzz":
        return finish(await (await import("./fuzz-cmd.js")).cmdFuzz(rest, cmdTest));
      case "camera":
        return finish(await cmdCamera(rest));
      case "report":
        return finish(await cmdReport(rest));
      case "import":
        return finish(await (await import("./import.js")).cmdImport(rest));
      case "record":
        return finish(await (await import("./record.js")).cmdRecord(rest));
      case "telemetry":
        return finish(await cmdTelemetry(rest, VERSION));
      case "--version":
      case "-v":
        console.log(VERSION);
        return;
    }
    console.log(HELP);
    process.exit(cmd && cmd !== "help" && cmd !== "--help" ? 1 : 0);
  } catch (e) {
    if (e instanceof Error && (e instanceof ConfigError || isUsageError(e))) console.error(pc.red(e.message));
    else console.error(pc.red(e instanceof Error ? (e.stack ?? e.message) : String(e)));
    await crash(e);
    return finish(2);
  }
}

async function cmdTest(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      version: { type: "string", multiple: true },
      platform: { type: "string", multiple: true },
      config: { type: "string", short: "c" },
      filter: { type: "string" },
      docker: { type: "boolean" },
      local: { type: "boolean" },
      sandbox: { type: "boolean" },
      "no-build": { type: "boolean" },
      "update-lock": { type: "boolean" },
      "keep-servers": { type: "boolean" },
      verbose: { type: "boolean" },
      json: { type: "boolean" },
      reporter: { type: "string", multiple: true },
      watch: { type: "boolean" },
      "all-cells": { type: "boolean" },
      "build-on-change": { type: "boolean" },
      reload: { type: "boolean" },
      tests: { type: "string" },
      screenshots: { type: "string" },
      video: { type: "string" },
    },
  });
  const dir = resolve(positionals[0] ?? ".");
  const shots = values.screenshots;
  if (shots && !["failures", "steps", "off"].includes(shots)) {
    console.error(pc.red(`--screenshots must be failures, steps or off, got "${shots}"`));
    return 2;
  }
  const video = values.video;
  if (video && !["failures", "all", "off"].includes(video)) {
    console.error(pc.red(`--video must be failures, all or off, got "${video}"`));
    return 2;
  }
  const withTests = <T extends { testsDir: string; screenshots: string; video: string }>(p: T): T => ({
    ...p,
    ...(values.tests ? { testsDir: resolve(values.tests) } : {}),
    ...(shots ? { screenshots: shots } : {}),
    ...(video ? { video } : {}),
  });
  const reporters = parseReporters(values.reporter);
  if (values.watch) return (await import("./watch.js")).runWatch(dir, values);
  let project = withTests(loadProject(dir, { versions: values.version, platforms: values.platform, configFile: values.config }));
  const quiet = !!values.json;
  const out = (s = "") => !quiet && console.log(s);

  if (project.build && !values["no-build"]) {
    out(pc.dim(`$ ${project.build}`));
    const r = spawnSync(project.build, { cwd: dir, shell: true, stdio: quiet ? "ignore" : ["ignore", "ignore", "inherit"] });
    if (r.status !== 0) {
      console.error(pc.red(`build failed (exit ${r.status})`));
      return 2;
    }
    project = withTests(loadProject(dir, { versions: values.version, platforms: values.platform, configFile: values.config }));
  }

  const meta = project.pluginPath && existsSync(project.pluginPath) ? readPluginMeta(project.pluginPath) : null;
  out(`${pc.bold("hopper")}  ${meta ? `${meta.name} ${pc.dim(meta.version)}` : project.name}`);
  const tty = process.stdout.isTTY && !quiet;
  const { runDir } = await prepareRun(project, { updateLock: values["update-lock"], onProgress: (m) => tty && process.stdout.write(`\x1b[2K\r${pc.dim("  " + m.slice(0, 70))}`) });
  if (tty) process.stdout.write("\x1b[2K\r");

  const result = await executeRun(runDir, {
    mode: values.sandbox ? "sandbox" : values.docker ? "docker" : values.local ? "local" : "auto",
    filter: values.filter,
    patchCacheDir: join(DEFAULT_CACHE, "patched"),
    onEvent: quiet ? undefined : printer(!!values.verbose),
  });
  const tests = result.cells.flatMap((c) => c.tests);
  noteUsage(
    {
      platforms: [...new Set(project.platforms)].sort().join(","),
      mode: values.sandbox ? "sandbox" : values.docker ? "docker" : values.local ? "local" : "auto",
      plugin: !!project.pluginPath,
      network: project.network ? project.network.proxy.platform : "none",
      server_from: !!project.from,
      custom_jar: !!project.serverJar,
      bedrock: project.bedrock,
      services: project.services.length > 0,
      clock: !!project.clock,
      isolation: project.isolation,
      screenshots: project.screenshots,
      video: project.video,
      load_test: tests.some((t) => t.perf),
      soak_test: tests.some((t) => t.soak),
      fuzz: tests.some((t) => t.findings),
      reporters: reporters.map((r) => r.format).sort().join(",") || "none",
    },
    {
      tests: tests.length,
      passed: result.summary.passed,
      failed: result.summary.failed,
      cells: result.cells.length,
      versions: new Set(result.cells.map((c) => c.version)).size,
      duration_s: Math.round(result.summary.durationMs / 1000),
    },
  );
  if (values.json) console.log(JSON.stringify(result, null, 2));
  else printSummary(result, runDir);
  if (reporters.length) writeReports(result, runDir, reporters, quiet ? () => {} : console.log);
  if (!values["keep-servers"]) dropServerFolders(runDir);
  const keep = Number(process.env.HOPPER_KEEP_RUNS ?? 20);
  pruneRuns(runDir, Number.isInteger(keep) && keep > 0 ? keep : 20);
  return result.status === "passed" ? 0 : 1;
}

function printer(verbose: boolean) {
  return (e: RunEvent) => {
    switch (e.type) {
      case "cell:start":
        console.log(`\n  ${pc.bold(e.cell.replace("-", " "))}  ${pc.dim("booting")}`);
        break;
      case "cell:booted":
        if (process.stdout.isTTY) process.stdout.write(`\x1b[1A\x1b[2K  ${pc.bold(e.cell.replace("-", " "))}  ${pc.dim(`booted in ${secs(e.bootMs)}`)}\n`);
        else console.log(pc.dim(`    booted in ${secs(e.bootMs)}`));
        break;
      case "cell:end":
        if (e.error) console.log(pc.magenta(`    server error: ${e.error.split("\n").slice(0, 12).join("\n    ")}`));
        break;
      case "test:end": {
        const name = e.name.length > 48 ? e.name.slice(0, 47) + "…" : e.name;
        console.log(`    ${block(e.status)} ${name.padEnd(50)} ${pc.dim(secs(e.durationMs))}`);
        if (e.error && e.status !== "passed") console.log(pc.dim(`      ${e.error.split("\n").slice(0, 8).join("\n      ")}`));
        break;
      }
      case "server:line":
        if (verbose) console.log(pc.dim(`      | ${e.line}`));
        break;
    }
  };
}

function perfLine(m: NonNullable<RunResult["cells"][number]["metricsSummary"]>) {
  const f = (v: number | null, unit = "") => (v === null ? "-" : `${v}${unit}`);
  return `tps min ${f(m.tpsMin)} avg ${f(m.tpsAvg)} · mspt avg ${f(m.msptAvg)} p95 ${f(m.msptP95)} max ${f(m.msptMax)} · heap ${f(m.heapMaxMb, " MB")} · cpu avg ${f(m.cpuAvgPct, "%")} max ${f(m.cpuMaxPct, "%")} · gc ${m.gcMs} ms`;
}

function printSummary(r: RunResult, runDir: string) {
  const s = r.summary;
  const parts = [s.passed && pc.green(`${s.passed} passed`), s.failed && pc.red(`${s.failed} failed`), s.errored && pc.magenta(`${s.errored} errored`), s.skipped && pc.dim(`${s.skipped} skipped`)].filter(Boolean);
  const broken = r.cells.filter((c) => c.error);
  if (broken.length) parts.push(pc.magenta(`${broken.length} server${broken.length > 1 ? "s" : ""} failed to run (${broken.map((c) => c.key).join(", ")})`));
  console.log(`\n  ${block(r.status)} ${parts.join(pc.dim(" · ")) || pc.dim("no tests")}  ${pc.dim(secs(s.durationMs))}`);
  for (const c of r.cells) {
    const m = c.metricsSummary;
    if (m && m.samples) console.log(pc.dim(`  ${c.key.padEnd(18)} ${perfLine(m)}`));
    for (const t of c.tests) {
      if (!t.perf) continue;
      const b = t.perf.bots;
      console.log(`  ${pc.bold(t.name)} ${pc.dim(`(${c.key})`)}`);
      console.log(pc.dim(`    bots ${b.joined}/${b.requested} joined${b.failed ? `, ${b.failed} failed` : ""}${b.disconnected ? `, ${b.disconnected} disconnected` : ""}`));
      console.log(pc.dim(`    ${perfLine(t.perf.summary)}`));
      for (const l of t.perf.limits) console.log(`    ${l.ok ? pc.green("■") : pc.red("■")} ${l.metric} ${l.metric.endsWith("min") ? ">=" : "<="} ${l.limit}  ${pc.dim(`actual ${l.actual ?? "no data"}`)}`);
    }
    if (c.watchdog.length) console.log(pc.yellow(`  ${c.key}: watchdog reported ${c.watchdog.length} main-thread stall(s)`));
  }
  if (r.coverage) {
    const c = r.coverage;
    const unused = c.commands.filter((x) => x.uses === 0).map((x) => `/${x.name}`);
    console.log(pc.dim(`  coverage: ${c.commands.length - unused.length}/${c.commands.length} commands (${c.percent}%)${unused.length ? `, unused: ${unused.join(", ")}` : ""}`));
  }
  const flaky = r.cells.flatMap((c) => c.tests.filter((t) => t.flaky).map((t) => `${t.name} (${c.key})`));
  if (flaky.length) console.log(pc.yellow(`  flaky: passed on a retry: ${flaky.join(", ")}`));
  printRobust(r);
  console.log(pc.dim(`  results: ${relative(process.cwd(), runDir) || "."}/result.json\n`));
}

function cmdInit(argv: string[]) {
  const dir = resolve(argv[0] ?? ".");
  const target = join(dir, "hopper.yml");
  if (existsSync(target)) {
    console.log(pc.yellow("hopper.yml already exists"));
    return;
  }
  const gradle = existsSync(join(dir, "gradlew")) || existsSync(join(dir, "build.gradle")) || existsSync(join(dir, "build.gradle.kts"));
  const maven = existsSync(join(dir, "pom.xml"));
  const build = gradle ? (existsSync(join(dir, "gradlew")) ? "./gradlew build -q" : "gradle build -q") : maven ? "mvn -q package -DskipTests" : null;
  const jarGlob = gradle ? "build/libs/*.jar" : maven ? "target/*.jar" : "plugin.jar";
  const pluginYml = ["src/main/resources/plugin.yml", "src/main/resources/paper-plugin.yml"].map((p) => join(dir, p)).find(existsSync);
  const firstCommand = pluginYml ? (readFileSync(pluginYml, "utf8").match(/^commands:\s*\n\s+([\w-]+):/m)?.[1] ?? null) : null;

  writeFileSync(
    target,
    `server:
  platform: paper
  version: "1.21.4"
plugin: ${jarGlob}
${build ? `build: ${build}\n` : ""}plugins: []
tests: hopper/tests
`,
  );
  const testsDir = join(dir, "hopper", "tests");
  mkdirSync(testsDir, { recursive: true });
  writeFileSync(
    join(testsDir, "smoke.yml"),
    `name: plugin loads and ${firstCommand ? `/${firstCommand} answers` : "a player can join"}
players: [alice]
op: [alice]
steps:
${firstCommand ? `  - alice: /${firstCommand}\n  - expect.chat: { player: alice, matches: "/.+/" }\n` : `  - expect.player: { name: alice, online: true }\n`}`,
  );
  const gi = join(dir, ".gitignore");
  if (existsSync(gi) && !readFileSync(gi, "utf8").includes(".hopper")) writeFileSync(gi, readFileSync(gi, "utf8").replace(/\n?$/, "\n.hopper/\n"));
  console.log(`created ${pc.bold("hopper.yml")} and ${pc.bold("hopper/tests/smoke.yml")}\nrun ${pc.bold("hopper test")}, or ${pc.bold('hopper generate "cover the main commands"')}`);
}

async function cmdGenerate(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { dir: { type: "string" }, model: { type: "string" } } });
  const goal = positionals.join(" ").trim() || "Write end-to-end tests that cover the plugin's main commands, permissions and GUIs.";
  const dir = resolve(values.dir ?? ".");
  const { runAgent } = await import("@hopperci/agent");
  console.log(`${pc.bold("hopper agent")}  ${pc.dim(goal)}\n`);
  const result = await runAgent({
    projectDir: dir,
    goal,
    model: values.model,
    onEvent: (e) => {
      switch (e.type) {
        case "status":
          console.log(pc.dim(`  ${e.text}`));
          break;
        case "thinking":
          console.log(`\n  ${e.text.split("\n").join("\n  ")}\n`);
          break;
        case "tool":
          console.log(pc.dim(`  › ${e.name} ${e.summary}`));
          break;
        case "tool_result":
          if (!e.ok) console.log(pc.yellow(`    ${e.summary}`));
          break;
        case "file":
          console.log(`  ${pc.green("+")} ${e.path}`);
          break;
        case "test_run":
          console.log(`    ${block(e.status)} ${e.path}${e.error ? pc.dim(` - ${e.error.split("\n")[0]}`) : ""}`);
          break;
        case "error":
          console.error(pc.red(`  ${e.text}`));
          break;
      }
    },
  });
  console.log(`\n${result.summary}\n`);
  if (result.suspectedBugs.length) {
    console.log(pc.bold(pc.red("  suspected bugs")));
    for (const b of result.suspectedBugs) console.log(`  - ${b}`);
    console.log();
  }
  return 0;
}

async function cmdCamera(argv: string[]): Promise<number> {
  const { cameraLogin, cameraAccount, cameraAuthDir } = await import("@hopperci/core/camera");
  const sub = argv[0];
  if (sub === "login") {
    console.log("Sign in with the Microsoft account that owns Minecraft: Java Edition.");
    const a = await cameraLogin((url, code) => console.log(`\n  open ${pc.bold(url)} and enter ${pc.bold(code)}\n`));
    console.log(`camera signs in as ${pc.bold(a.name)}; tokens are in ${cameraAuthDir()}`);
    return 0;
  }
  if (sub === "status") {
    const a = await cameraAccount();
    console.log(a ? `camera account: ${a.name}` : 'no camera account; run "hopper camera login"');
    return a ? 0 : 1;
  }
  if (sub === "logout") {
    const { rmSync } = await import("node:fs");
    rmSync(cameraAuthDir(), { recursive: true, force: true });
    console.log("camera tokens removed");
    return 0;
  }
  console.log("usage: hopper camera login | status | logout");
  return 1;
}

main();
