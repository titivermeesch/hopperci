import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "./context.js";

const JAR = "hopper-clock.jar";
const START = "hopper-clock.start";

export function clockAgentJar(): string {
  return join(dirname(fileURLToPath(import.meta.url)), "..", "assets", JAR);
}

/** ISO date-time -> epoch millis. A date without a zone is read as UTC. */
export function parseClock(v: unknown, where = "clock"): number {
  const s = String(v).trim();
  const withZone = /[zZ]|[+-]\d\d:?\d\d$/.test(s) || !s.includes("T") ? s : `${s}Z`;
  const ms = Date.parse(withZone);
  if (Number.isNaN(ms)) throw new Error(`${where}: "${s}" is not a date-time (use e.g. 2026-12-24T23:59:30Z)`);
  return ms;
}

/** "90s", "15m", "2h", "3d", "1w", "-1h", "500ms" -> millis. */
export function parseClockDuration(v: unknown): number {
  const m = String(v).trim().match(/^(-?\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)$/);
  if (!m) throw new Error(`clock.advance: "${v}" is not a duration (use e.g. 90s, 15m, 2h, 3d, 1w)`);
  const unit = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as "ms"]!;
  return Math.round(Number(m[1]) * unit);
}

const CLOCK_STEP = /^\s*-?\s*(clock|clock\.set|clock\.advance)\s*:/m;

/** The agent costs a little on class loading, so only attach it when something uses the clock. */
export function clockNeeded(projectClock: string | null, testsDir: string): boolean {
  if (projectClock) return true;
  if (!existsSync(testsDir)) return false;
  const walk = (d: string): boolean => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        if (walk(p)) return true;
      } else if (/\.ya?ml$/.test(f) && CLOCK_STEP.test(readFileSync(p, "utf8"))) return true;
      else if (/\.test\.[mc]?[jt]s$/.test(f) && /\bclock\b/.test(readFileSync(p, "utf8"))) return true;
    }
    return false;
  };
  return walk(testsDir);
}

export function installClockAgent(serverDir: string, projectClock: string | null) {
  copyFileSync(clockAgentJar(), join(serverDir, JAR));
  writeFileSync(join(serverDir, START), projectClock ? String(parseClock(projectClock, "hopper.yml clock")) : "");
}

export function clockJvmArgs(serverDir: string): string[] {
  if (!existsSync(join(serverDir, JAR))) return [];
  const start = existsSync(join(serverDir, START)) ? readFileSync(join(serverDir, START), "utf8").trim() : "";
  return [`-javaagent:${JAR}${start ? `=${start}` : ""}`];
}

async function each(ctx: TestContext, op: Record<string, unknown>) {
  const clients = ctx.servers.size ? [...ctx.servers.values()] : [ctx.harness];
  let millis = 0;
  for (const c of clients) millis = (await c.call<{ millis: number }>("clock", op)).millis;
  return millis;
}

export async function clockSet(ctx: TestContext, value: unknown) {
  const ms = parseClock(value, "clock.set");
  return ctx.step(`clock.set ${new Date(ms).toISOString()}`, "action", () => each(ctx, { action: "set", millis: ms }));
}

export async function clockAdvance(ctx: TestContext, value: unknown) {
  const ms = parseClockDuration(value);
  return ctx.step(`clock.advance ${value}`, "action", () => each(ctx, { action: "advance", millis: ms }));
}

/** Start of a test: back to the project clock, then the test's own `clock:` if it has one. */
export async function prepareTestClock(ctx: TestContext, testClock: unknown) {
  if (testClock !== undefined && testClock !== null) {
    await clockSet(ctx, testClock);
    return;
  }
  await each(ctx, { action: "reset" }).catch(() => {});
}

export function withTestClock(testClock: unknown, run: (ctx: TestContext) => Promise<void>) {
  return async (ctx: TestContext) => {
    await prepareTestClock(ctx, testClock);
    await run(ctx);
  };
}
