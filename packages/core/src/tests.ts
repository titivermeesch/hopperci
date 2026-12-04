import { readFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import type { TestContext } from "./context.js";
import { parseDuration, toLocation } from "./util.js";
import { parseBrainSpec } from "./brains.js";
import { parseLoad, runLoad } from "./load.js";
import { robustKind, robustRun, validateRobust } from "./robust-tests.js";
import { restartStep } from "./restart.js";
import { clockAdvance, clockSet, withTestClock } from "./clock.js";
import { sqlStep } from "./expect-extra.js";
import { bedrockName, expectForm } from "./bedrock-shared.js";
import type { TestResult } from "./results.js";

export interface TestDef {
  file: string;
  name: string;
  players: string[];
  op: string[];
  permissions: Record<string, string[]>;
  events: string[]; // event types to subscribe before the test starts
  timeoutMs?: number;
  uniqueNames?: boolean;
  retries?: number;
  run: (ctx: TestContext) => Promise<void>;
  /** Same test with player names replaced everywhere (YAML tests only). */
  rename?: (names: Record<string, string>) => TestDef;
  /** beforeAll and afterAll of the test's file. Every test in a file shares the same object. */
  fileHooks?: FileHooks;
}

export interface FileHooks {
  beforeAll?: TestDef;
  afterAll?: TestDef;
}

/** Runs a hook like a test: fresh context, events subscribed, plugin errors checked, joined players reset after. */
export type HookRunner = (hook: TestDef) => Promise<TestResult>;

/**
 * Runs each file's beforeAll before its first test and afterAll after its last. Feed it the tests in file order:
 * call enter() before each test and leave() after the last one. Both return the hook results to report, which are
 * only the ones that did not pass, so a passing hook doesn't count as a test.
 */
export class FileHookTracker {
  private current: { hooks: FileHooks; skip: string | null } | null = null;
  constructor(private runHook: HookRunner) {}

  /** `skip` is set when the file's beforeAll failed. Report the test as skipped with that reason instead of running it. */
  async enter(def: TestDef): Promise<{ skip: string | null; results: TestResult[] }> {
    const hooks = def.fileHooks;
    if (this.current && this.current.hooks === hooks) return { skip: this.current.skip, results: [] };
    const results = await this.leave();
    if (!hooks) return { skip: null, results };
    this.current = { hooks, skip: null };
    if (hooks.beforeAll) {
      const r = await this.runHook(hooks.beforeAll);
      if (r.status !== "passed") {
        this.current.skip = `beforeAll failed: ${r.error ?? r.status}`;
        results.push(r);
      }
    }
    return { skip: this.current.skip, results };
  }

  /** afterAll runs even when beforeAll failed, so it can undo a partial setup. */
  async leave(): Promise<TestResult[]> {
    const hooks = this.current?.hooks;
    this.current = null;
    if (!hooks?.afterAll) return [];
    const r = await this.runHook(hooks.afterAll);
    return r.status === "passed" ? [] : [r];
  }
}

export function skippedResult(def: TestDef, reason: string): TestResult {
  return { file: def.file, name: def.name, status: "skipped", durationMs: 0, error: reason, steps: [], timeline: [] };
}

export function hookDef(file: string, kind: "beforeAll" | "afterAll", run: TestDef["run"], events: string[] = []): TestDef {
  return { file, name: `${kind} (${file})`, players: [], op: [], permissions: {}, events, uniqueNames: false, retries: 0, run };
}

export function substituteNames<T>(value: T, names: Record<string, string>): T {
  const keys = Object.keys(names).sort((a, b) => b.length - a.length);
  if (!keys.length) return value;
  const re = new RegExp(`\\b(${keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "g");
  const sub = (v: any): any => {
    if (typeof v === "string") return v.replace(re, (m) => names[m]);
    if (Array.isArray(v)) return v.map(sub);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [sub(k), sub(x)]));
    return v;
  };
  return sub(value);
}

export function uniqueNamesFor(players: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of players) {
    const p = bedrockName(raw);
    out[p] = `${p.slice(0, 11)}_${Math.random().toString(36).slice(2, 6)}`;
  }
  return out;
}

const ACTIONS = ["brain", "form", "say", "command", "click", "closeWindow", "hold", "use", "useOn", "place", "dig", "attack", "goto", "look", "jump", "sneak", "sprint", "drop", "respawn", "leave", "join"];
const CONTROL = ["console", "wait", "tick.freeze", "tick.unfreeze", "tick.step", "setBlock", "fill", "give", "teleport", "subscribe", "op", "deop", "permission", "restart", "clock.set", "clock.advance", "sql"];
const EXPECTS = ["server", "form", "chat", "noChat", "actionbar", "title", "window", "inventory", "block", "player", "permission", "console", "log", "event", "balance", "placeholder", "scoreboard", "kicked", "file", "entity", "bossbar", "tablist", "nametag", "hologram", "particle", "sound", "sql"];

export const STEP_REFERENCE = { actions: ACTIONS, control: CONTROL, expects: EXPECTS };

type Step = Record<string, unknown>;

const HOOKS = ["beforeEach", "afterEach", "beforeAll", "afterAll"] as const;
type Hooks = { beforeEach: Step[]; afterEach: Step[] };

/** Validate a YAML test document. Returns a list of problems (empty when valid). */
export function validateTestYaml(content: string): string[] {
  let doc: any;
  try {
    doc = YAML.parse(content);
  } catch (e) {
    return [`not valid YAML: ${(e as Error).message}`];
  }
  const tests: any[] = Array.isArray(doc?.tests) ? doc.tests : [doc];
  const errors: string[] = [];
  const hooks: [string, any[]][] = [];
  for (const h of HOOKS) {
    if (doc?.[h] === undefined) continue;
    if (!Array.isArray(doc.tests)) errors.push(`${h} only works at the top of a file with tests:`);
    else if (!Array.isArray(doc[h])) errors.push(`${h} must be a list of steps`);
    else hooks.push([h, doc[h]]);
  }
  tests.forEach((t, ti) => {
    const where = tests.length > 1 ? `tests[${ti}]` : "test";
    if (!t || typeof t !== "object") return errors.push(`${where}: must be a mapping`);
    if (!t.name) errors.push(`${where}: missing name`);
    if (t.load) {
      try {
        parseLoad(t.load, t.limits);
      } catch (e) {
        errors.push(`${where}: ${(e as Error).message}`);
      }
      if (t.steps !== undefined && !Array.isArray(t.steps)) errors.push(`${where}: steps must be a list`);
    } else if (!robustKind(t) && (!Array.isArray(t.steps) || !t.steps.length)) errors.push(`${where}: steps must be a non-empty list (or use load:, fuzz: or soak:)`);
    const players: string[] = (t.players ?? []).map(String).map(bedrockName);
    for (const p of players) if (!/^[A-Za-z0-9_]{3,16}$/.test(p)) errors.push(`${where}: player name "${p}" must be 3-16 letters, digits or _`);
    errors.push(...validateRobust(t, players, checkStep).map((e) => `${where}: ${e}`));
    (t.steps ?? []).forEach((s: any, si: number) => {
      const e = checkStep(s, players);
      if (e) errors.push(`${where} step ${si + 1}: ${e}`);
    });
    for (const [h, steps] of hooks) if (h.endsWith("Each")) steps.forEach((s, si) => {
      const e = checkStep(s, players);
      if (e) errors.push(`${where} ${h} step ${si + 1}: ${e}`);
    });
  });
  // No players are online during beforeAll and afterAll.
  for (const [h, steps] of hooks) if (h.endsWith("All")) steps.forEach((s, si) => {
    const e = checkStep(s, []);
    if (e) errors.push(`${h} step ${si + 1}: ${e}`);
  });
  return errors;
}

function normalizeStep(s: any): any {
  return typeof s === "string" && /^[\w.]+$/.test(s) ? { [s]: null } : s;
}

function checkStep(s: any, players: string[]): string | null {
  s = normalizeStep(s);
  if (!s || typeof s !== "object" || Array.isArray(s)) return `must be a mapping with one key, got ${JSON.stringify(s)}`;
  const keys = Object.keys(s);
  if (keys.length !== 1) return `must have exactly one key, got ${keys.join(", ")}`;
  const [key, at] = keys[0].split("@");
  if (at !== undefined && !/^[a-z][a-z0-9_-]*$/.test(at)) return `"${keys[0]}": server name after @ must be lowercase letters, digits, - or _`;
  if (CONTROL.includes(key)) return null;
  if (key.startsWith("expect.")) {
    const kind = key.slice(7);
    return EXPECTS.includes(kind) ? null : `unknown expectation "${key}" (known: ${EXPECTS.map((x) => "expect." + x).join(", ")})`;
  }
  const [who, action] = key.split(".");
  if (!players.includes(who)) return `unknown step "${key}": "${who}" is not in players [${players.join(", ")}] and not a known step`;
  if (action && !ACTIONS.includes(action)) return `unknown action "${action}" (known: ${ACTIONS.join(", ")})`;
  return null;
}

export function loadTestFile(testsDir: string, file: string): TestDef[] {
  const content = readFileSync(join(testsDir, file), "utf8");
  const problems = validateTestYaml(content);
  if (problems.length) throw new Error(`${file}: ${problems.join("; ")}`);
  const doc = YAML.parse(content);
  const raw: any[] = Array.isArray(doc.tests) ? doc.tests : [doc];
  const hooks: Hooks = { beforeEach: (doc.beforeEach ?? []).map(normalizeStep), afterEach: (doc.afterEach ?? []).map(normalizeStep) };
  const all = (kind: "beforeAll" | "afterAll") => {
    if (!doc[kind]?.length) return undefined;
    const def = toDef(file, { name: kind, steps: doc[kind] });
    return hookDef(file, kind, def.run, def.events);
  };
  const fileHooks: FileHooks | undefined = doc.beforeAll?.length || doc.afterAll?.length ? { beforeAll: all("beforeAll"), afterAll: all("afterAll") } : undefined;
  return raw.map((t) => toDef(file, t, hooks, fileHooks));
}

/**
 * Runs `after` even when `before` or the test fails. When both the test and `after` fail, the test's error wins
 * because it is the cause.
 */
export function withHooks<C>(run: (ctx: C) => Promise<void>, before?: (ctx: C) => Promise<void>, after?: (ctx: C) => Promise<void>): (ctx: C) => Promise<void> {
  if (!before && !after) return run;
  return async (ctx) => {
    let failure: unknown;
    try {
      await before?.(ctx);
      await run(ctx);
    } catch (e) {
      failure = e;
    }
    try {
      await after?.(ctx);
    } catch (e) {
      failure ??= e;
    }
    if (failure !== undefined) throw failure;
  };
}

function toDef(file: string, t: any, hooks: Hooks = { beforeEach: [], afterEach: [] }, fileHooks?: FileHooks): TestDef {
  {
    const steps: Step[] = (t.steps ?? []).map(normalizeStep);
    const events = new Set<string>(t.events ?? []);
    for (const s of [...hooks.beforeEach, ...steps, ...hooks.afterEach]) {
      const [key, v] = Object.entries(s)[0];
      const k = key.split("@")[0];
      if (k === "expect.event") events.add(String((v as any).type));
      if (k === "subscribe") for (const e of [v].flat()) events.add(String(e));
    }
    return {
      file,
      name: String(t.name),
      players: (t.players ?? []).map(String),
      op: [t.op ?? []].flat().map(String),
      permissions: t.permissions ?? {},
      events: [...events],
      timeoutMs: t.timeout ? parseDuration(t.timeout, 5000) : undefined,
      uniqueNames: t.uniqueNames,
      retries: t.retries !== undefined ? Number(t.retries) : undefined,
      run: withTestClock(t.clock, withHooks(robustRun(t, steps, (ctx, s) => runSteps(ctx, s.map(normalizeStep))) ?? (t.load
        ? async (ctx) => {
            await runSteps(ctx, steps);
            await runLoad(ctx, parseLoad(t.load, t.limits), ctx.pluginName);
          }
        : (ctx) => runSteps(ctx, steps)),
        hooks.beforeEach.length ? (ctx) => runSteps(ctx, hooks.beforeEach) : undefined,
        hooks.afterEach.length ? (ctx) => runSteps(ctx, hooks.afterEach) : undefined)),
      rename: (names) => ({ ...toDef(file, substituteNames({ ...t, name: undefined }, names), substituteNames(hooks, names), fileHooks), name: String(t.name) }),
      fileHooks,
    };
  }
}

async function runSteps(ctx: TestContext, steps: Step[]) {
  for (const s of steps) {
    const [key, value] = Object.entries(s)[0];
    await runStep(ctx, key, value);
  }
}

const labelOf = (key: string, v: unknown) => `${key}${v === null || v === undefined ? "" : typeof v === "object" ? " " + JSON.stringify(v) : ": " + v}`;

async function runStep(ctx: TestContext, fullKey: string, v: any): Promise<void> {
  const [key, at] = fullKey.split("@");
  const label = labelOf(fullKey, v);
  const view = at ? ctx.on(at) : { server: ctx.server, expect: ctx.expect };
  const o = (v ?? {}) as Record<string, any>;
  const t = (x: any) => ({ ...x, timeoutMs: x?.timeout !== undefined ? parseDuration(x.timeout, ctx.timeoutMs) : undefined, withinMs: x?.within !== undefined ? parseDuration(x.within, 1000) : undefined });

  if (key.startsWith("expect.")) {
    const e = view.expect;
    switch (key.slice(7)) {
      case "server":
        return e.onServer(o.player, t(o));
      case "chat":
        return e.chat(o.player, t(o));
      case "noChat":
        return e.chat(o.player, { ...t(o), not: true });
      case "actionbar":
        return e.actionbar(o.player, t(o));
      case "title":
        return e.title(o.player, t(o));
      case "window":
        return e.window(o.player, t(o));
      case "inventory":
        return e.inventory(o.player, t(o));
      case "block":
        return e.block(o.at, t(o));
      case "player":
        return e.player(o.name ?? o.player, t(o));
      case "permission":
        return e.permission(o.player, t(o));
      case "console":
        return e.consoleOutput(t(o));
      case "log":
        return e.log(t(o));
      case "event":
        return e.event(t(o));
      case "balance":
        return e.balance(o.player, t(o));
      case "placeholder":
        return e.placeholder(o.player, t(o));
      case "scoreboard":
        return e.scoreboard(o.player, t(o));
      case "kicked":
        return e.kicked(o.player, t(o));
      case "file":
        return e.file(o.path, t(o));
      case "entity":
        return e.entity(t(o));
      case "bossbar":
        return e.bossbar(o.player, t(o));
      case "tablist":
        return e.tablist(o.player, t(o));
      case "nametag":
        return e.nametag(o.player, t(o));
      case "hologram":
        return e.hologram(t(o));
      case "particle":
        return e.particle(o.player, t(o));
      case "sound":
        return e.sound(o.player, t(o));
      case "sql":
        return e.sql(t(o));
      case "form":
        return expectForm(ctx, t(o));
    }
    throw new Error(`unknown expectation ${key}`);
  }

  const srv = view.server;
  switch (key) {
    case "console":
      await srv.console(String(v));
      return;
    case "wait":
      return ctx.step(label, "action", () => new Promise((r) => setTimeout(r, parseDuration(v, 1000))));
    case "tick.freeze":
      await srv.tick("freeze");
      return;
    case "tick.unfreeze":
      await srv.tick("unfreeze");
      return;
    case "tick.step":
      await srv.tick("step", Number(v ?? 1));
      return;
    case "setBlock":
      await srv.setBlock(o.at, o.type);
      return;
    case "fill":
      await srv.fill(o.from, o.to, o.type);
      return;
    case "give":
      await srv.give(o.player, o.item, o.amount ?? 1, o.name);
      return;
    case "teleport":
      await srv.teleport(o.player, o.at);
      return;
    case "subscribe":
      await ctx.step(label, "action", () => srv.subscribe([v].flat().map(String)));
      return;
    case "op":
      await srv.op(String(v), true);
      return;
    case "deop":
      await srv.op(String(v), false);
      return;
    case "permission":
      await srv.permission(o.player, o.node, o.value ?? true);
      return;
    case "restart":
      return restartStep(ctx, at, v);
    case "clock.set":
      await clockSet(ctx, v);
      return;
    case "clock.advance":
      await clockAdvance(ctx, v);
      return;
    case "sql":
      return sqlStep(ctx, o as any);
  }

  const [who, action] = key.split(".");
  await ctx.step(label, "action", async () => {
    if (action === "join") {
      await ctx.addPlayer(who);
      return;
    }
    const p = ctx.player(who);
    const where = Array.isArray(v) ? v : (o.at ?? v);
    switch (action) {
      case undefined: {
        const text = String(v);
        return text.startsWith("/") ? p.command(text) : p.say(text);
      }
      case "brain":
        return p.brain(parseBrainSpec(v), ctx.testsDir);
      case "form":
        return (p as any).form(typeof v === "number" || typeof v === "string" ? { button: v } : o);
      case "say":
        return p.say(String(v));
      case "command":
        return p.command(String(v));
      case "click":
        return p.click(typeof v === "number" ? { slot: v } : typeof v === "string" ? { item: v } : o);
      case "closeWindow":
        return p.closeWindow();
      case "hold":
        return p.hold(typeof v === "number" ? v : String(v));
      case "use":
        return p.use();
      case "useOn":
        return p.useOn(toLocation(where));
      case "place":
        return p.place(toLocation(where), o.item);
      case "dig":
        return p.dig(toLocation(where));
      case "attack":
        return p.attack(String(v));
      case "goto":
        return p.goto(toLocation(where));
      case "look":
        return p.look(toLocation(where));
      case "jump":
        return p.jump();
      case "sneak":
        return p.setControl("sneak", v !== false);
      case "sprint":
        return p.setControl("sprint", v !== false);
      case "drop":
        return p.drop(typeof v === "string" ? v : o.item, !!o.all);
      case "respawn":
        return p.respawn();
      case "leave":
        return p.leave();
    }
    throw new Error(`unknown action ${key}`);
  });
}
