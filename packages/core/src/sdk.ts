// Public API for TypeScript test files:
//   import { test } from "@hopperci/core/test";
//   test("buys a sword", { players: ["alice"] }, async ({ server, alice, expect }) => { ... });

import type { Player } from "./bot.js";
import type { Expectations, ServerApi, TestContext } from "./context.js";
import { parseBrainSpec } from "./brains.js";

export interface TestOptions {
  players?: string[];
  op?: string[];
  permissions?: Record<string, string[]>;
  /** Event classes to record from the start (needed for expect.event on events fired early). */
  events?: string[];
  timeout?: string | number;
}

export type TestPlayer = Pick<Player, "say" | "command" | "click" | "closeWindow" | "hold" | "use" | "useOn" | "place" | "dig" | "attack" | "goto" | "look" | "jump" | "drop" | "respawn" | "leave"> & {
  name: string;
  /** The underlying Mineflayer bot, for anything the helpers do not cover. */
  bot: any;
  /** Start a brain ("fighter", "wander", a module path, or { use, ...options }); null stops it. */
  brain: (spec: string | { use: string; [k: string]: any } | null) => Promise<void>;
};

export type TestArgs = {
  server: ServerApi;
  expect: Expectations;
  player: (name: string) => TestPlayer;
  join: (name: string) => Promise<TestPlayer>;
  /** Wrap custom code as a named step in the report. */
  step: <T>(label: string, fn: () => Promise<T>) => Promise<T>;
} & Record<string, any>;

export interface RegisteredTest {
  name: string;
  options: TestOptions;
  fn: (args: TestArgs) => Promise<void>;
}

const REGISTRY_KEY = Symbol.for("hopperci.registry");
function registry(): RegisteredTest[] {
  const g = globalThis as any;
  return (g[REGISTRY_KEY] ??= []);
}

export function test(name: string, optionsOrFn: TestOptions | ((a: TestArgs) => Promise<void>), maybeFn?: (a: TestArgs) => Promise<void>) {
  const options = typeof optionsOrFn === "function" ? {} : optionsOrFn;
  const fn = typeof optionsOrFn === "function" ? optionsOrFn : maybeFn!;
  registry().push({ name, options, fn });
}

/** Used by the runner: take everything registered while a file was imported. */
export function drainRegistry(): RegisteredTest[] {
  const r = registry();
  return r.splice(0, r.length);
}

const ACTIONS = ["say", "command", "click", "closeWindow", "hold", "use", "useOn", "place", "dig", "attack", "goto", "look", "jump", "drop", "respawn", "leave"] as const;

export function wrapPlayer(ctx: TestContext, p: Player): TestPlayer {
  const w: any = { name: p.name, get bot() { return p.bot; } };
  w.brain = (spec: any) => ctx.step(`${p.name}.brain ${spec ? (typeof spec === "string" ? spec : spec.use) : "off"}`, "action", () => p.brain(parseBrainSpec(spec), ctx.testsDir));
  for (const a of ACTIONS) {
    w[a] = (...args: any[]) => ctx.step(`${p.name}.${a}${args.length ? " " + args.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") : ""}`, "action", () => (p as any)[a](...args));
  }
  return w;
}

export function buildArgs(ctx: TestContext): TestArgs {
  const args: TestArgs = {
    server: ctx.server,
    expect: ctx.expect,
    player: (name) => wrapPlayer(ctx, ctx.player(name)),
    join: async (name) => wrapPlayer(ctx, await ctx.step(`${name}.join`, "action", () => ctx.addPlayer(name))),
    step: (label, fn) => ctx.step(label, "action", fn),
  };
  for (const [name, p] of ctx.players) args[name] = wrapPlayer(ctx, p);
  return args;
}
