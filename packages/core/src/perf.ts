import type { HarnessClient } from "./harness-client.js";
import type { PerfLimitResult, PerfSample, PerfSummary } from "./results.js";

export class MetricsSampler {
  samples: PerfSample[] = [];
  private timer: NodeJS.Timeout | null = null;
  private started = 0;
  private lastGcMs: number | null = null;
  private busy = false;
  extra: () => Partial<PerfSample> = () => ({});

  private stream = Math.random().toString(36).slice(2, 8);

  constructor(private client: HarnessClient, private everyMs = 2000, private max = 3600) {}

  async start() {
    this.started = Date.now();
    await this.client.call("metrics", { stream: this.stream }).catch(() => null); // primes CPU and tick deltas
    this.timer = setInterval(() => this.take(), this.everyMs);
  }

  private async take() {
    if (this.busy) return;
    this.busy = true;
    try {
      const m = await this.client.call<any>("metrics", { stream: this.stream }, 5000);
      const gcDelta = this.lastGcMs === null ? 0 : Math.max(0, m.gcMs - this.lastGcMs);
      this.lastGcMs = m.gcMs;
      this.samples.push({
        t: Date.now() - this.started,
        tick: m.tick,
        tps: m.tps,
        maxTickGapMs: m.maxTickGapMs,
        msptAvg: m.msptAvg,
        msptP95: m.msptP95,
        msptMax: m.msptMax,
        heapUsedMb: m.heapUsedMb,
        heapMaxMb: m.heapMaxMb,
        cpuProcessPct: m.cpuProcessPct,
        cpuSystemPct: m.cpuSystemPct,
        gcMs: gcDelta,
        threads: m.threads,
        players: m.players,
        entities: m.entities,
        chunks: m.chunks,
        ...this.extra(),
      });
      if (this.samples.length > this.max) this.samples.shift();
    } catch {
      // a missed sample is fine; a stalled server shows up as a gap
    } finally {
      this.busy = false;
    }
  }

  stop(): PerfSample[] {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return this.samples;
  }
}

const nums = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => typeof x === "number" && Number.isFinite(x));
const avg = (xs: number[]) => (xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const max = (xs: number[]) => (xs.length ? round(Math.max(...xs)) : null);
const min = (xs: number[]) => (xs.length ? round(Math.min(...xs)) : null);
const round = (v: number) => Math.round(v * 100) / 100;
function pct(xs: number[], p: number) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return round(s[Math.min(s.length - 1, Math.ceil(s.length * p) - 1)]);
}

export function summarize(samples: PerfSample[]): PerfSummary {
  return {
    samples: samples.length,
    tpsMin: min(nums(samples.map((s) => s.tps))),
    tpsAvg: avg(nums(samples.map((s) => s.tps))),
    msptAvg: avg(nums(samples.map((s) => s.msptAvg))),
    msptP95: pct(nums(samples.map((s) => s.msptP95)), 0.95),
    msptMax: max(nums(samples.map((s) => s.msptMax ?? s.maxTickGapMs))),
    heapMaxMb: max(nums(samples.map((s) => s.heapUsedMb))),
    cpuAvgPct: avg(nums(samples.map((s) => s.cpuProcessPct))),
    cpuMaxPct: max(nums(samples.map((s) => s.cpuProcessPct))),
    gcMs: Math.round(nums(samples.map((s) => s.gcMs)).reduce((a, b) => a + b, 0)),
    entitiesMax: max(nums(samples.map((s) => s.entities))),
    chunksMax: max(nums(samples.map((s) => s.chunks))),
  };
}

/** `limits` from a load test: { tps: { min }, mspt: { avg, p95, max }, heapMb: { max }, cpu: { avg, max }, gcMs: { max }, disconnects, pluginErrors } */
export function checkLimits(limits: Record<string, any>, s: PerfSummary, counts: { disconnects: number; pluginErrors: number; joinFailures: number }): PerfLimitResult[] {
  const out: PerfLimitResult[] = [];
  const add = (metric: string, limit: unknown, actual: number | null, ok: (a: number, l: number) => boolean) => {
    if (limit === undefined || limit === null) return;
    const l = Number(limit);
    out.push({ metric, limit: l, actual, ok: actual !== null && ok(actual, l) });
  };
  const lte = (a: number, l: number) => a <= l;
  add("tps.min", limits.tps?.min, s.tpsMin, (a, l) => a >= l);
  add("tps.avg", limits.tps?.avg, s.tpsAvg, (a, l) => a >= l);
  add("mspt.avg", limits.mspt?.avg, s.msptAvg, lte);
  add("mspt.p95", limits.mspt?.p95, s.msptP95, lte);
  add("mspt.max", limits.mspt?.max, s.msptMax, lte);
  add("heapMb.max", limits.heapMb?.max ?? limits.memory?.max, s.heapMaxMb, lte);
  add("cpu.avg", limits.cpu?.avg, s.cpuAvgPct, lte);
  add("cpu.max", limits.cpu?.max, s.cpuMaxPct, lte);
  add("gcMs.max", limits.gcMs?.max, s.gcMs, lte);
  add("entities.max", limits.entities?.max, s.entitiesMax, lte);
  add("disconnects", limits.disconnects, counts.disconnects, lte);
  add("joinFailures", limits.joinFailures, counts.joinFailures, lte);
  add("pluginErrors", limits.pluginErrors, counts.pluginErrors, lte);
  return out;
}

export function describeLimit(r: PerfLimitResult): string {
  const [name, kind] = r.metric.split(".");
  const op = kind === "min" || (name === "tps" && kind === "avg") ? ">=" : "<=";
  return `${r.metric} ${op} ${r.limit}: ${r.actual ?? "no data"}`;
}
