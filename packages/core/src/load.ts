import { fork, type ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StepFailure, type TestContext } from "./context.js";
import { MetricsSampler, checkLimits, describeLimit, summarize } from "./perf.js";
import type { PerfResult } from "./results.js";
import { parseDuration, sleep } from "./util.js";

export interface LoadSpec {
  bots: number;
  joinMs: number;
  durationMs: number;
  prefix: string;
  commands: string[];
  loop: string[];
  loopEveryMs: number;
  brain: unknown;
  sampleMs: number;
  botsPerProcess: number;
  limits: Record<string, any>;
}

export function parseLoad(raw: any, limits: any): LoadSpec {
  const bots = Number(raw.bots);
  if (!Number.isInteger(bots) || bots < 1 || bots > 1000) throw new Error("load.bots must be a whole number from 1 to 1000");
  const prefix = String(raw.prefix ?? "load");
  if (!/^[A-Za-z0-9_]{1,6}$/.test(prefix)) throw new Error("load.prefix must be 1-6 letters, digits or _");
  return {
    bots,
    joinMs: parseDuration(raw.join, Math.min(60_000, bots * 250)),
    durationMs: parseDuration(raw.duration, 60_000),
    prefix,
    commands: [raw.commands ?? []].flat().map(String),
    loop: [raw.loop ?? []].flat().map(String),
    loopEveryMs: parseDuration(raw.every, 5000),
    brain: raw.brain ?? null,
    sampleMs: parseDuration(raw.sample, 1000),
    botsPerProcess: Math.max(1, Number(raw.botsPerProcess ?? 20)),
    limits: limits ?? {},
  };
}

const hostScript = join(dirname(fileURLToPath(import.meta.url)), "bot-host.js");

export async function runLoad(ctx: TestContext, spec: LoadSpec, pluginName: string | null): Promise<PerfResult> {
  const suffix = Math.random().toString(36).slice(2, 5);
  const names = Array.from({ length: spec.bots }, (_, i) => `${spec.prefix}${i}_${suffix}`.slice(0, 16));
  const joined = new Set<string>();
  const failed = new Map<string, string>();
  const kicks: Record<string, number> = {};
  let disconnected = 0;

  const hosts: ChildProcess[] = [];
  const perHost = spec.botsPerProcess;
  const sampler = new MetricsSampler(ctx.harness, spec.sampleMs);
  sampler.extra = () => ({ bots: joined.size });
  await sampler.start();
  const t0 = Date.now();

  try {
    await ctx.step(`${spec.bots} bots join over ${Math.round(spec.joinMs / 1000)}s`, "action", async () => {
      for (let h = 0; h * perHost < names.length; h++) {
        const chunk = names.slice(h * perHost, (h + 1) * perHost);
        const child = fork(hostScript, [], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
        child.on("error", () => {});
        child.on("message", (m: any) => {
          if (m.type === "joined") joined.add(m.name);
          else if (m.type === "failed") failed.set(m.name, m.error);
          else if (m.type === "kicked") {
            kicks[m.reason] = (kicks[m.reason] ?? 0) + 1;
            if (joined.delete(m.name)) disconnected++;
          } else if (m.type === "left") {
            if (joined.delete(m.name)) disconnected++;
          } else if (m.type === "log") ctx.record({ kind: "action", player: null, text: m.text });
        });
        hosts.push(child);
        child.send({
          type: "start",
          host: ctx.host,
          port: ctx.port,
          version: ctx.botVersion,
          bots: chunk.map((name) => ({ name, delayMs: Math.round((names.indexOf(name) * spec.joinMs) / Math.max(1, names.length)) })),
          commands: spec.commands,
          loop: spec.loop,
          loopEveryMs: spec.loopEveryMs,
          brain: spec.brain,
          testsDir: ctx.testsDir,
        });
      }
      const deadline = Date.now() + spec.joinMs + 35_000;
      while (joined.size + failed.size + disconnected < names.length && Date.now() < deadline) await sleep(250);
      ctx.record({ kind: "action", player: null, text: `${joined.size} of ${names.length} bots online${failed.size ? `, ${failed.size} failed to join` : ""}` });
      if (joined.size === 0) throw new Error(`no bot could join: ${[...failed.values()][0] ?? "timeout"}`);
    });

    const loadStart = sampler.samples.length;
    await ctx.step(`load for ${Math.round(spec.durationMs / 1000)}s`, "action", () => sleep(spec.durationMs));
    const samples = sampler.stop();
    const measured = samples.slice(loadStart);
    const summary = summarize(measured.length ? measured : samples);
    const pluginErrors = ctx.logs.filter((x) => x.l.thrown && (!pluginName || x.l.plugin === pluginName)).length;
    const limits = checkLimits(spec.limits, summary, { disconnects: disconnected, pluginErrors, joinFailures: failed.size });

    const result: PerfResult = {
      bots: { requested: names.length, joined: joined.size + disconnected, failed: failed.size, disconnected, kicks },
      durationMs: Date.now() - t0,
      samples,
      summary,
      limits,
    };
    ctx.perf = result;
    const failures: string[] = [];
    for (const l of limits) {
      await ctx.assert(`limit ${describeLimit(l)}`, () => ({ ok: l.ok, actual: l.actual, message: describeLimit(l) }), { timeoutMs: 0 }).catch(() => failures.push(describeLimit(l)));
    }
    if (failures.length) throw new StepFailure(`limits exceeded: ${failures.join("; ")}`);
    return result;
  } finally {
    sampler.stop();
    for (const h of hosts) if (h.connected) h.send({ type: "stop" });
    await sleep(1500);
    for (const h of hosts) if (h.exitCode === null) h.kill();
  }
}
