import type { TestContext } from "./context.js";
import { parseFuzz, runFuzz } from "./fuzz.js";
import { parseSoak, runSoak } from "./soak.js";
import { parseUpgrade, runUpgrade } from "./restart.js";

type Step = Record<string, unknown>;

/** fuzz: and soak: tests need no steps of their own; upgrade: still runs the test's steps after the upgrade. */
export function robustKind(t: any): "fuzz" | "soak" | null {
  if (t?.fuzz !== undefined) return "fuzz";
  if (t?.soak !== undefined) return "soak";
  return null;
}

export function validateRobust(t: any, players: string[], checkStep: (s: any, players: string[]) => string | null): string[] {
  const errors: string[] = [];
  const kinds = ["fuzz", "soak", "load", "upgrade"].filter((k) => t?.[k] !== undefined);
  if (kinds.length > 1) errors.push(`use only one of ${kinds.join(", ")} per test`);
  const tryParse = (f: () => unknown) => {
    try {
      f();
    } catch (e) {
      errors.push((e as Error).message);
    }
  };
  if (t?.fuzz !== undefined) tryParse(() => parseFuzz(t.fuzz, t.invariants));
  if (t?.soak !== undefined) {
    tryParse(() => parseSoak(t.soak, t.limits));
    if (Array.isArray(t.soak?.each)) t.soak.each.forEach((s: any, i: number) => {
      const e = checkStep(s, players);
      if (e) errors.push(`soak.each step ${i + 1}: ${e}`);
    });
  }
  if (t?.upgrade !== undefined) {
    tryParse(() => parseUpgrade(t.upgrade));
    (t.upgrade?.steps ?? []).forEach((s: any, i: number) => {
      const e = checkStep(s, players);
      if (e) errors.push(`upgrade step ${i + 1}: ${e}`);
    });
  }
  return errors;
}

export function robustRun(t: any, steps: Step[], runSteps: (ctx: TestContext, steps: Step[]) => Promise<void>): ((ctx: TestContext) => Promise<void>) | null {
  if (t?.fuzz !== undefined) {
    const spec = parseFuzz(t.fuzz, t.invariants);
    return async (ctx) => {
      await runSteps(ctx, steps);
      await runFuzz(ctx, spec);
    };
  }
  if (t?.soak !== undefined) {
    const spec = parseSoak(t.soak, t.limits);
    return async (ctx) => {
      await runSteps(ctx, steps);
      await runSoak(ctx, spec, (s) => runSteps(ctx, s));
    };
  }
  if (t?.upgrade !== undefined) {
    const up = parseUpgrade(t.upgrade);
    return (ctx) => runUpgrade(ctx, up, (s) => runSteps(ctx, s), steps);
  }
  return null;
}
