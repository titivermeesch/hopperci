import type { HarnessClient, HarnessEvent, HarnessLog } from "./harness-client.js";
import { Player, type Recorder } from "./bot.js";
import type { PerfResult, StepResult, TimelineEntry } from "./results.js";
import { errorMessage, itemKey, sleep, toLocation, type Vec3Like } from "./util.js";
import { sameType } from "./compat.js";
import { bedrockName, isBedrockSpec } from "./bedrock-shared.js";

export class StepFailure extends Error {
  constructor(message: string, public actual?: unknown) {
    super(message);
  }
}

export interface TextMatch {
  contains?: string;
  equals?: string;
  matches?: string | RegExp;
}

function toRegExp(m: string | RegExp): RegExp {
  if (m instanceof RegExp) return m;
  const lit = m.match(/^\/(.*)\/([gimsuy]*)$/);
  return lit ? new RegExp(lit[1], lit[2]) : new RegExp(m);
}

export function textMatches(text: string, m: TextMatch): boolean {
  if (m.equals !== undefined) return text.trim() === String(m.equals).trim();
  if (m.contains !== undefined) return text.toLowerCase().includes(String(m.contains).toLowerCase());
  if (m.matches !== undefined) return toRegExp(m.matches).test(text);
  return true;
}

export function describeMatch(m: TextMatch): string {
  if (m.equals !== undefined) return `equal to "${m.equals}"`;
  if (m.contains !== undefined) return `containing "${m.contains}"`;
  if (m.matches !== undefined) return `matching ${m.matches}`;
  return "anything";
}

type Check = { ok: boolean; actual?: unknown; message: string };

/** Shared state for one test: players, the harness, the timeline and the step list. */
export class TestContext implements Recorder {
  players = new Map<string, Player>();
  timeline: TimelineEntry[] = [];
  steps: StepResult[] = [];
  events: { at: number; e: HarnessEvent }[] = [];
  logs: { at: number; l: HarnessLog }[] = [];
  /** Expectations look at what happened since this moment (start of the last action step). */
  mark = Date.now();
  tick: number | null = null;
  testsDir = ".";
  defaultServer = "server";
  screenshots: { dir: string; runDir: string } | null = null;
  camera: import("./camera/index.js").CameraController | null = null;
  shotMode: "failures" | "steps" | "off" = "failures";
  videoMode: "off" | "failures" | "all" = "off";
  onStepDone: ((s: StepResult) => Promise<void>) | null = null;
  pluginName: string | null = null;
  perf: PerfResult | undefined;
  lifecycle: import("./restart.js").Lifecycle | null = null;
  robust: Partial<Pick<import("./results.js").TestResult, "soak" | "findings">> = {};
  private stepDepth = 0;
  readonly started = Date.now();
  readonly server: ServerApi;
  readonly expect: Expectations;
  /** Backends by name (multi-server networks). Single servers have one entry. */
  servers = new Map<string, HarnessClient>();
  private views = new Map<string, { server: ServerApi; expect: Expectations }>();

  constructor(
    public harness: HarnessClient,
    public host: string,
    public port: number,
    public botVersion: string,
    public timeoutMs: number,
  ) {
    this.server = new ServerApi(this);
    this.expect = new Expectations(this, this.server);
  }

  clientOf(name: string): HarnessClient {
    const c = this.servers.get(name);
    if (!c) throw new Error(`unknown server "${name}" (servers: ${[...this.servers.keys()].join(", ") || "none"})`);
    return c;
  }

  /** Server API and expectations bound to one backend (`console@arena`). */
  on(name: string) {
    let v = this.views.get(name);
    if (!v) {
      this.clientOf(name);
      const server = new ServerApi(this, name);
      v = { server, expect: new Expectations(this, server) };
      this.views.set(name, v);
    }
    return v;
  }

  /** Which backend a player is on. */
  async locate(player: string): Promise<{ name: string; client: HarnessClient } | null> {
    if (this.servers.size <= 1) return this.servers.size ? { name: [...this.servers.keys()][0], client: this.harness } : null;
    for (const [name, client] of this.servers) {
      const p = await client.call<any>("player", { name: player }).catch(() => null);
      if (p?.online) return { name, client };
    }
    return null;
  }

  record(entry: any) {
    this.timeline.push({ t: Date.now() - this.started, tick: entry.tick ?? this.tick, ...entry } as TimelineEntry);
  }

  /** Pass a chat line a bot got on to the camera when it follows that bot. */
  relayChat(player: string, json: unknown, text: string) {
    this.camera?.relay(player, json, text);
  }

  onEvent(e: HarnessEvent) {
    this.events.push({ at: Date.now(), e });
    this.record({ kind: "event", name: e.name, fields: e.fields, tick: e.tick });
  }

  onLog(l: HarnessLog) {
    this.logs.push({ at: Date.now(), l });
    this.record({ kind: "log", level: l.level, message: l.message, thrown: l.thrown, plugin: l.plugin, tick: l.tick });
  }

  async refreshTick() {
    try {
      this.tick = (await this.harness.call<{ tick: number }>("currentTick")).tick;
    } catch {
      this.tick = null;
    }
  }

  /** Run `fn` as a recorded step. Nested calls (SDK helpers used inside a YAML step) are not recorded twice. */
  async step<T>(label: string, kind: "action" | "expect", fn: () => Promise<T>): Promise<T> {
    if (this.stepDepth > 0) return fn();
    this.stepDepth++;
    await this.refreshTick();
    if (kind === "action") this.mark = Date.now();
    const s: StepResult = { index: this.steps.length, label, status: "passed", durationMs: 0, tick: this.tick, error: null, at: Date.now() - this.started };
    this.steps.push(s);
    const t0 = Date.now();
    let timed = false;
    try {
      const r = await fn();
      if (kind === "action" && this.onStepDone) await this.onStepDone(s).catch(() => {});
      s.durationMs = Date.now() - t0;
      timed = true;
      // HOPPER_STEP_PAUSE_MS slows a run down to watching speed, e.g. to record a demo with the camera.
      const pause = Number(process.env.HOPPER_STEP_PAUSE_MS) || 0;
      if (pause > 0) await new Promise((res) => setTimeout(res, pause));
      return r;
    } catch (e) {
      s.status = "failed";
      s.error = errorMessage(e);
      if (e instanceof StepFailure && e.actual !== undefined) s.actual = e.actual;
      throw e;
    } finally {
      if (!timed) s.durationMs = Date.now() - t0;
      this.stepDepth--;
    }
  }

  player(name: string): Player {
    const p = this.players.get(name);
    if (!p) throw new Error(`unknown player "${name}" - add it to players: [...]`);
    return p;
  }

  /** UDP port of Geyser on the default server; 0 when Bedrock is off. */
  bedrockPort = 0;

  async addPlayer(spec: string): Promise<Player> {
    const name = bedrockName(spec);
    let p = this.players.get(name);
    if (!p) {
      if (isBedrockSpec(spec)) {
        const { BedrockPlayer } = await import("./bedrock.js");
        p = new BedrockPlayer(name, this.host, this.bedrockPort, this) as unknown as Player;
      } else p = new Player(name, this.host, this.port, this.botVersion, this);
      this.players.set(name, p);
    }
    if (!p.connected) await p.join();
    return p;
  }

  /** Poll `check` until ok or timeout. */
  async until(check: () => Promise<Check> | Check, timeoutMs = this.timeoutMs, intervalMs = 100): Promise<Check> {
    const deadline = Date.now() + timeoutMs;
    let last: Check = { ok: false, message: "not checked" };
    for (;;) {
      try {
        last = await check();
      } catch (e) {
        last = { ok: false, message: errorMessage(e) };
      }
      if (last.ok || Date.now() >= deadline) return last;
      await sleep(intervalMs);
    }
  }

  /** Assert check passes (retrying), or with `not`, that it never passes during `withinMs`. */
  async assert(label: string, check: () => Promise<Check> | Check, opts: { timeoutMs?: number; not?: boolean; withinMs?: number } = {}) {
    return this.step(label, "expect", async () => {
      if (opts.not) {
        const within = opts.withinMs ?? 1000;
        const deadline = Date.now() + within;
        while (Date.now() < deadline) {
          const c = await Promise.resolve(check()).catch((e) => ({ ok: false, message: errorMessage(e) }) as Check);
          if (c.ok) throw new StepFailure(`expected not: ${c.message}`, c.actual);
          await sleep(100);
        }
        return;
      }
      const c = await this.until(check, opts.timeoutMs ?? this.timeoutMs);
      if (!c.ok) throw new StepFailure(c.message, c.actual);
    });
  }
}

/** Server-side actions and queries, through the harness. */
export class ServerApi {
  constructor(private ctx: TestContext, readonly target?: string) {}
  private step<T>(label: string, kind: "action" | "expect", fn: () => Promise<T>): Promise<T> {
    return this.ctx.step(this.target ? `[${this.target}] ${label}` : label, kind, fn);
  }
  get h(): HarnessClient {
    return this.target ? this.ctx.clientOf(this.target) : this.ctx.harness;
  }
  /** Client of the server the player is on (explicit @server wins). */
  async hp(player: string): Promise<HarnessClient> {
    if (this.target) return this.h;
    return (await this.ctx.locate(player))?.client ?? this.h;
  }

  async console(command: string): Promise<string[]> {
    const cmd = command.replace(/^\//, "");
    return this.step(`console: ${cmd}`, "action", async () => {
      const r = await this.h.call<{ output: string[] }>("console", { command: cmd });
      this.ctx.record({ kind: "console", command: cmd, output: r.output });
      return r.output;
    });
  }
  async setBlock(at: Vec3Like | number[], type: string) {
    const loc = toLocation(at);
    return this.step(`setBlock ${loc.x} ${loc.y} ${loc.z} ${type}`, "action", () => this.h.call("setBlock", { location: loc, type: itemKey(type) }));
  }
  async fill(from: Vec3Like | number[], to: Vec3Like | number[], type: string) {
    return this.step(`fill ${type}`, "action", () => this.h.call("fill", { from: toLocation(from), to: toLocation(to), type: itemKey(type) }));
  }
  async give(player: string, item: string, amount = 1, name?: string) {
    return this.step(`give ${player} ${amount} ${item}`, "action", async () => (await this.hp(player)).call("give", { player, type: itemKey(item), amount, name }));
  }
  async teleport(player: string, at: Vec3Like | number[]) {
    const loc = toLocation(at);
    return this.step(`teleport ${player} ${loc.x} ${loc.y} ${loc.z}`, "action", async () => (await this.hp(player)).call("teleport", { player, location: loc }));
  }
  async op(player: string, value = true) {
    return this.step(`${value ? "op" : "deop"} ${player}`, "action", async () => (await this.hp(player)).call("setOp", { player, value }));
  }
  async permission(player: string, node: string, value = true) {
    return this.step(`permission ${player} ${node}=${value}`, "action", async () => (await this.hp(player)).call("setPermission", { player, node, value }));
  }
  async tick(action: "freeze" | "unfreeze" | "step" | "sprint", count?: number) {
    return this.step(`tick ${action}${count ? ` ${count}` : ""}`, "action", async () => {
      try {
        return await this.h.call("tick", { action, count }, 60_000);
      } catch (e) {
        if (/unsupported/i.test(errorMessage(e))) throw new Error("tick control needs Paper or Purpur 1.20.3 or newer and does not work on Folia");
        throw e;
      }
    });
  }
  async subscribe(events: string[]) {
    const r = await this.h.call<{ subscribed: string[]; missing: string[] }>("subscribe", { events });
    if (r.missing.length) throw new Error(`unknown event class: ${r.missing.join(", ")}`);
    return r;
  }
  async player(name: string) {
    return (await this.hp(name)).call<any>("player", { name });
  }
  block(at: Vec3Like | number[]) {
    return this.h.call<{ type: string; data: string }>("block", { location: toLocation(at) });
  }
  readFile(path: string) {
    return this.h.call<{ content: string }>("readFile", { path }).then((r) => r.content);
  }
  async balance(player: string) {
    return (await this.hp(player)).call<{ balance: number }>("balance", { player }).then((r) => r.balance);
  }
  async placeholder(player: string, text: string) {
    return (await this.hp(player)).call<{ text: string }>("placeholder", { player, text }).then((r) => r.text);
  }
  async scoreboard(player: string) {
    return (await this.hp(player)).call<{ title: string; lines: string[] } | null>("scoreboard", { player });
  }
  entities(opts: { location?: Vec3Like; radius?: number; type?: string }) {
    return this.h.call<any[]>("entities", opts);
  }
  async hasPermission(player: string, node: string) {
    return (await this.hp(player)).call<{ value: boolean }>("permission", { player, node }).then((r) => r.value);
  }
}

type PlayerRef = string | { name: string };
const pname = (p: PlayerRef) => (typeof p === "string" ? p : p.name);

/** All expectations. Each retries until it passes or times out. */
export class Expectations {
  constructor(private ctx: TestContext, private server: ServerApi) {}
  private assert(label: string, check: Parameters<TestContext["assert"]>[1], opts: Parameters<TestContext["assert"]>[2]) {
    return this.ctx.assert(this.server.target ? `[${this.server.target}] ${label}` : label, check, opts);
  }
  private opt(o: any) {
    return { timeoutMs: o?.timeoutMs, not: o?.not, withinMs: o?.withinMs };
  }

  chat(player: PlayerRef, m: TextMatch & { timeoutMs?: number; not?: boolean }, position?: "chat" | "system" | "actionbar") {
    const name = pname(player);
    const label = `expect.${position === "actionbar" ? "actionbar" : "chat"} ${name} ${describeMatch(m)}`;
    return this.assert(
      m.not ? `${label} (not)` : label,
      () => {
        const p = this.ctx.player(name);
        const lines = p.chatSince(this.ctx.mark).filter((c) => (position ? c.position === position : c.position !== "actionbar"));
        const hit = lines.find((c) => textMatches(c.text, m));
        return hit
          ? { ok: true, message: `${name} received "${hit.text}"` }
          : { ok: false, actual: lines.map((c) => c.text).slice(-10), message: `${name} got no ${position === "actionbar" ? "action bar" : "chat"} message ${describeMatch(m)}` };
      },
      this.opt(m),
    );
  }

  actionbar(player: PlayerRef, m: TextMatch & { timeoutMs?: number; not?: boolean }) {
    return this.chat(player, m, "actionbar");
  }

  title(player: PlayerRef, m: TextMatch & { timeoutMs?: number; not?: boolean; subtitle?: boolean }) {
    const name = pname(player);
    return this.assert(
      `expect.title ${name} ${describeMatch(m)}`,
      () => {
        const p = this.ctx.player(name);
        const ts = p.titles.filter((t) => t.at >= this.ctx.mark);
        const hit = ts.find((t) => textMatches(t.text, m));
        return hit ? { ok: true, message: `${name} saw title "${hit.text}"` } : { ok: false, actual: ts.map((t) => t.text), message: `${name} saw no title ${describeMatch(m)}` };
      },
      this.opt(m),
    );
  }

  window(player: PlayerRef, o: { title?: string; slot?: number; item?: string; closed?: boolean; timeoutMs?: number; not?: boolean }) {
    const name = pname(player);
    const parts = [o.closed ? "closed" : null, o.title ? `title "${o.title}"` : null, o.slot !== undefined ? `slot ${o.slot}` : null, o.item ? `item ${o.item}` : null].filter(Boolean);
    return this.assert(
      `expect.window ${name} ${parts.join(" ")}`,
      () => {
        const w = this.ctx.player(name).currentWindow();
        if (o.closed) return w ? { ok: false, actual: w.title, message: `${name} still has "${w.title}" open` } : { ok: true, message: `${name} has no window open` };
        if (!w) return { ok: false, actual: null, message: `${name} has no window open` };
        if (o.title && !w.title.toLowerCase().includes(o.title.toLowerCase())) return { ok: false, actual: w.title, message: `open window is "${w.title}", expected "${o.title}"` };
        if (o.item || o.slot !== undefined) {
          const want = o.item ? itemKey(o.item) : null;
          const items = o.slot !== undefined ? w.items.filter((i) => i.slot === o.slot) : w.items;
          const hit = items.find((i) => !want || sameType(i.type, want) || (i.name ?? "").toLowerCase().includes(o.item!.toLowerCase()));
          if (!hit) return { ok: false, actual: w.items, message: `window "${w.title}" has no ${o.item ?? "item"}${o.slot !== undefined ? ` in slot ${o.slot}` : ""}` };
        }
        return { ok: true, message: `${name} has "${w.title}" open` };
      },
      this.opt(o),
    );
  }

  inventory(player: PlayerRef, o: { has?: string; lacks?: string; count?: number; name?: string; timeoutMs?: number; not?: boolean }) {
    const name = pname(player);
    const item = o.has ?? o.lacks;
    if (!item) throw new Error("expect.inventory needs has or lacks");
    return this.assert(
      `expect.inventory ${name} ${o.has ? "has" : "lacks"} ${o.count ? o.count + " " : ""}${item}`,
      async () => {
        const p = await this.server.player(name);
        if (!p) return { ok: false, message: `${name} is offline` };
        const key = itemKey(item);
        const stacks = [...p.inventory, ...(p.armor ?? [])].filter((i: any) => sameType(i.type, key) && (!o.name || (i.name ?? "").includes(o.name)));
        const total = stacks.reduce((s: number, i: any) => s + i.amount, 0);
        const summary = p.inventory.map((i: any) => `${i.amount}x ${i.type}`);
        if (o.lacks) return total === 0 ? { ok: true, message: `${name} has no ${item}` } : { ok: false, actual: summary, message: `${name} has ${total} ${item}` };
        const ok = o.count !== undefined ? total === o.count : total > 0;
        return ok ? { ok: true, message: `${name} has ${total} ${item}` } : { ok: false, actual: summary, message: `${name} has ${total} ${item}, expected ${o.count ?? "at least 1"}` };
      },
      this.opt(o),
    );
  }

  block(at: Vec3Like | number[], o: { is: string; timeoutMs?: number; not?: boolean }) {
    const loc = toLocation(at);
    return this.assert(
      `expect.block ${loc.x} ${loc.y} ${loc.z} is ${o.is}`,
      async () => {
        const b = await this.server.block(loc);
        return sameType(b.type, itemKey(o.is)) ? { ok: true, message: `block is ${b.type}` } : { ok: false, actual: b.type, message: `block at ${loc.x} ${loc.y} ${loc.z} is ${b.type}, expected ${o.is}` };
      },
      this.opt(o),
    );
  }

  player(name: string, o: { gamemode?: string; health?: number; op?: boolean; world?: string; online?: boolean; near?: { at: any; radius?: number }; timeoutMs?: number; not?: boolean }) {
    const what = Object.entries(o).filter(([k]) => !["timeoutMs", "not"].includes(k)).map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : v}`).join(" ");
    return this.assert(
      `expect.player ${name} ${what}`,
      async () => {
        const p = await this.server.player(name);
        const online = !!p?.online;
        if (o.online !== undefined && online !== o.online) return { ok: false, actual: { online }, message: `${name} is ${online ? "online" : "offline"}` };
        if (o.online === false) return { ok: true, message: `${name} is offline` };
        if (!p) return { ok: false, message: `${name} is offline` };
        const fails: string[] = [];
        if (o.gamemode && String(p.gameMode).toLowerCase() !== o.gamemode.toLowerCase()) fails.push(`gamemode is ${p.gameMode}`);
        if (o.health !== undefined && Math.abs(p.health - o.health) > 0.01) fails.push(`health is ${p.health}`);
        if (o.op !== undefined && p.op !== o.op) fails.push(`op is ${p.op}`);
        if (o.world && p.location.world !== o.world) fails.push(`world is ${p.location.world}`);
        if (o.near) {
          const c = toLocation(o.near.at);
          const d = Math.hypot(p.location.x - c.x, p.location.y - c.y, p.location.z - c.z);
          if (d > (o.near.radius ?? 2)) fails.push(`is ${d.toFixed(1)} blocks from ${c.x} ${c.y} ${c.z}`);
        }
        return fails.length ? { ok: false, actual: { gameMode: p.gameMode, health: p.health, op: p.op, location: p.location }, message: `${name}: ${fails.join(", ")}` } : { ok: true, message: `${name} matches` };
      },
      this.opt(o),
    );
  }

  permission(player: string, o: { node: string; value?: boolean; timeoutMs?: number; not?: boolean }) {
    const want = o.value ?? true;
    return this.assert(
      `expect.permission ${player} ${o.node}=${want}`,
      async () => {
        const v = await this.server.hasPermission(player, o.node);
        return v === want ? { ok: true, message: `${player} ${o.node}=${v}` } : { ok: false, actual: v, message: `${player} has ${o.node}=${v}` };
      },
      this.opt(o),
    );
  }

  consoleOutput(o: TextMatch & { command: string; timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.console "${o.command}" ${describeMatch(o)}`,
      async () => {
        const r = await this.server.h.call<{ output: string[] }>("console", { command: o.command.replace(/^\//, "") });
        const text = r.output.join("\n");
        return textMatches(text, o) ? { ok: true, message: "console output matches" } : { ok: false, actual: r.output, message: `output of "${o.command}" is not ${describeMatch(o)}` };
      },
      this.opt(o),
    );
  }

  log(o: TextMatch & { timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.log ${describeMatch(o)}`,
      () => {
        const hit = this.ctx.logs.filter((x) => x.at >= this.ctx.mark).find((x) => textMatches(`${x.l.message}\n${x.l.thrown ?? ""}`, o));
        return hit ? { ok: true, message: `log: ${hit.l.message}` } : { ok: false, message: `no WARN/ERROR log ${describeMatch(o)}` };
      },
      this.opt(o),
    );
  }

  async event(o: { type: string; count?: number; where?: Record<string, unknown>; timeoutMs?: number; not?: boolean }) {
    await this.server.subscribe([o.type]);
    const where = o.where ?? {};
    return this.assert(
      `expect.event ${o.type}${o.count !== undefined ? ` x${o.count}` : ""}${Object.keys(where).length ? " " + JSON.stringify(where) : ""}`,
      () => {
        const all = this.ctx.events.filter((x) => x.at >= this.ctx.mark && (x.e.name === o.type || x.e.class === o.type));
        const matching = all.filter((x) => Object.entries(where).every(([k, v]) => String(x.e.fields[k]).toLowerCase() === String(v).toLowerCase()));
        const ok = o.count !== undefined ? matching.length === o.count : matching.length > 0;
        return ok
          ? { ok: true, message: `${matching.length} ${o.type}` }
          : { ok: false, actual: all.map((x) => x.e.fields).slice(-5), message: `saw ${matching.length} matching ${o.type}${o.count !== undefined ? `, expected ${o.count}` : ""}` };
      },
      this.opt(o),
    );
  }

  balance(player: string, o: { equals?: number; atLeast?: number; atMost?: number; timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.balance ${player} ${o.equals !== undefined ? `= ${o.equals}` : o.atLeast !== undefined ? `>= ${o.atLeast}` : `<= ${o.atMost}`}`,
      async () => {
        const b = await this.server.balance(player);
        const ok = (o.equals === undefined || Math.abs(b - o.equals) < 1e-6) && (o.atLeast === undefined || b >= o.atLeast) && (o.atMost === undefined || b <= o.atMost);
        return ok ? { ok: true, message: `balance ${b}` } : { ok: false, actual: b, message: `${player} balance is ${b}` };
      },
      this.opt(o),
    );
  }

  placeholder(player: string, o: TextMatch & { text: string; timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.placeholder ${player} ${o.text} ${describeMatch(o)}`,
      async () => {
        const v = await this.server.placeholder(player, o.text);
        return textMatches(v, o) ? { ok: true, message: v } : { ok: false, actual: v, message: `${o.text} is "${v}"` };
      },
      this.opt(o),
    );
  }

  scoreboard(player: string, o: { title?: string; contains?: string; timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.scoreboard ${player}${o.title ? ` title "${o.title}"` : ""}${o.contains ? ` contains "${o.contains}"` : ""}`,
      async () => {
        const s = await this.server.scoreboard(player);
        if (!s) return { ok: false, actual: null, message: `${player} has no sidebar` };
        if (o.title && !s.title.toLowerCase().includes(o.title.toLowerCase())) return { ok: false, actual: s, message: `sidebar title is "${s.title}"` };
        if (o.contains && !s.lines.some((l) => l.toLowerCase().includes(o.contains!.toLowerCase()))) return { ok: false, actual: s, message: `sidebar has no line containing "${o.contains}"` };
        return { ok: true, message: "sidebar matches" };
      },
      this.opt(o),
    );
  }

  onServer(player: PlayerRef, o: { is: string; timeoutMs?: number; not?: boolean }) {
    const name = pname(player);
    return this.assert(
      `expect.server ${name} is ${o.is}`,
      async () => {
        const at = await this.ctx.locate(name);
        return at?.name === o.is ? { ok: true, message: `${name} is on ${o.is}` } : { ok: false, actual: at?.name ?? null, message: `${name} is on ${at?.name ?? "no server"}` };
      },
      this.opt(o),
    );
  }

  kicked(player: PlayerRef, o: { contains?: string; timeoutMs?: number; not?: boolean } = {}) {
    const name = pname(player);
    return this.assert(
      `expect.kicked ${name}${o.contains ? ` "${o.contains}"` : ""}`,
      () => {
        const k = this.ctx.player(name).kicked;
        if (!k) return { ok: false, message: `${name} was not kicked` };
        if (o.contains && !k.reason.toLowerCase().includes(o.contains.toLowerCase())) return { ok: false, actual: k.reason, message: `kick reason is "${k.reason}"` };
        return { ok: true, message: `kicked: ${k.reason}` };
      },
      this.opt(o),
    );
  }

  file(path: string, o: TextMatch & { timeoutMs?: number; not?: boolean }) {
    return this.assert(
      `expect.file ${path} ${describeMatch(o)}`,
      async () => {
        const c = await this.server.readFile(path);
        return textMatches(c, o) ? { ok: true, message: "file matches" } : { ok: false, actual: c.slice(0, 2000), message: `${path} is not ${describeMatch(o)}` };
      },
      this.opt(o),
    );
  }

  entity(o: { type: string; near: { at: any; radius?: number }; count?: number; timeoutMs?: number; not?: boolean }) {
    const c = toLocation(o.near.at);
    return this.assert(
      `expect.entity ${o.type} near ${c.x} ${c.y} ${c.z}${o.count !== undefined ? ` x${o.count}` : ""}`,
      async () => {
        const list = await this.server.entities({ location: c, radius: o.near.radius ?? 5, type: itemKey(o.type) });
        const ok = o.count !== undefined ? list.length === o.count : list.length > 0;
        return ok ? { ok: true, message: `${list.length} ${o.type}` } : { ok: false, actual: list.length, message: `found ${list.length} ${o.type}` };
      },
      this.opt(o),
    );
  }
}
