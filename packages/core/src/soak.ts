import { StepFailure, type TestContext } from "./context.js";
import type { PerfLimitResult, SoakResult } from "./results.js";
import { sleep } from "./util.js";

export interface SoakSpec {
  cycles: number;
  each: "join-leave" | "reload" | Record<string, unknown>[];
  players: number;
  limits: Record<string, any>;
}

export function parseSoak(raw: any, limits: any): SoakSpec {
  if (!raw || typeof raw !== "object") throw new Error("soak must be a mapping with cycles: and each:");
  const cycles = Number(raw.cycles ?? 100);
  if (!Number.isInteger(cycles) || cycles < 3 || cycles > 10000) throw new Error("soak.cycles must be a whole number from 3 to 10000");
  const each = raw.each ?? "join-leave";
  if (!(each === "join-leave" || each === "reload" || Array.isArray(each))) throw new Error("soak.each must be join-leave, reload, or a list of steps");
  const players = Number(raw.players ?? 1);
  if (!Number.isInteger(players) || players < 1 || players > 50) throw new Error("soak.players must be a whole number from 1 to 50");
  return { cycles, each, players, limits: limits ?? { heapGrowthMb: 64, leakedPlayers: 0, listenersGrowth: 0, tasksGrowth: 0, pluginErrors: 0 } };
}

const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round = (v: number) => Math.round(v * 10) / 10;

/**
 * Repeat a cycle many times and compare the start with the end: heap after GC, listeners, scheduled tasks and threads
 * of the plugin under test, and players the server still holds after they quit.
 */
export async function runSoak(ctx: TestContext, spec: SoakSpec, runSteps: (steps: Record<string, unknown>[], players: string[]) => Promise<void>) {
  const h = ctx.harness;
  const plugin = ctx.pluginName;
  const label = Array.isArray(spec.each) ? "steps" : spec.each;
  if (spec.each === "reload") ctx.record({ kind: "action", player: null, text: "Paper does not support /reload; this soak test checks what happens when someone runs it anyway" });
  const sample = async (cycle: number) => {
    const gc = await h.call<{ heapUsedMb: number }>("gc", {}, 30_000);
    const st = await h.call<{ listeners: number | null; tasks: number | null; threads: number }>("pluginStats", { plugin });
    return { cycle, heapMb: gc.heapUsedMb, listeners: st.listeners, tasks: st.tasks, threads: st.threads };
  };
  await h.call("leakCheck", { reset: true, minAgeMs: 0 }).catch(() => {});
  const samples: SoakResult["samples"] = [];
  const every = Math.max(1, Math.floor(spec.cycles / 12));
  const sfx = Math.random().toString(36).slice(2, 5);
  const botNames: string[] = [];

  await ctx.step(`soak: ${spec.cycles} cycles of ${label}`, "action", async () => {
    samples.push(await sample(0));
    for (let i = 1; i <= spec.cycles; i++) {
      if (spec.each === "join-leave") {
        const names = Array.from({ length: spec.players }, (_, k) => `sk${k}_${i}_${sfx}`.slice(0, 16));
        const ps = await Promise.all(names.map((n) => ctx.addPlayer(n)));
        await sleep(100);
        for (const p of ps) await p.leave();
        for (const n of names) ctx.players.delete(n);
        botNames.push(...names);
      } else if (spec.each === "reload") {
        await h.call("console", { command: "reload confirm" }, 120_000);
        await sleep(500);
      } else {
        await runSteps(spec.each, []);
      }
      if (i % every === 0 || i === spec.cycles) samples.push(await sample(i));
    }
  });

  const third = Math.max(1, Math.floor(samples.length / 3));
  const first = samples.slice(0, third);
  const last = samples.slice(-third);
  const heapGrowthMb = samples.length >= 3 ? round(avg(last.map((s) => s.heapMb)) - avg(first.map((s) => s.heapMb))) : null;
  const growth = (k: "listeners" | "tasks" | "threads") => {
    const a = samples[0][k];
    const b = samples[samples.length - 1][k];
    return a === null || b === null ? null : b - a;
  };
  await sleep(1500);
  const leak = await h.call<{ tracked: number; leaked: string[] }>("leakCheck", { minAgeMs: 1000 }, 60_000).catch(() => ({ tracked: 0, leaked: [] as string[] }));
  const leakedPlayers = leak.leaked.filter((n) => spec.each !== "join-leave" || botNames.includes(n));
  const pluginErrors = ctx.logs.filter((x) => x.l.thrown && (!plugin || x.l.plugin === plugin)).length;

  const limits: PerfLimitResult[] = [];
  const add = (metric: string, limit: unknown, actual: number | null) => {
    if (limit === undefined || limit === null) return;
    limits.push({ metric, limit: Number(limit), actual, ok: actual !== null && actual <= Number(limit) });
  };
  add("heapGrowthMb", spec.limits.heapGrowthMb, heapGrowthMb);
  add("leakedPlayers", spec.limits.leakedPlayers, leakedPlayers.length);
  add("listenersGrowth", spec.limits.listenersGrowth, growth("listeners"));
  add("tasksGrowth", spec.limits.tasksGrowth, growth("tasks"));
  add("threadsGrowth", spec.limits.threadsGrowth, growth("threads"));
  add("pluginErrors", spec.limits.pluginErrors, pluginErrors);

  ctx.robust.soak = { cycles: spec.cycles, each: label, samples, heapGrowthMb, leakedPlayers, limits };
  const failures: string[] = [];
  for (const l of limits) {
    const text = `${l.metric} <= ${l.limit}: ${l.actual ?? "no data"}${l.metric === "leakedPlayers" && leakedPlayers.length ? ` (${leakedPlayers.slice(0, 5).join(", ")}${leakedPlayers.length > 5 ? ", ..." : ""} still in memory after quitting)` : ""}`;
    await ctx.assert(`limit ${text}`, () => ({ ok: l.ok, actual: l.actual, message: text }), { timeoutMs: 0 }).catch(() => failures.push(text));
  }
  if (failures.length) throw new StepFailure(`soak limits exceeded: ${failures.join("; ")}`);
}
