import { StepFailure, textMatches, type TestContext } from "./context.js";
import type { Player } from "./bot.js";
import type { Finding } from "./results.js";
import { errorMessage, sleep } from "./util.js";

export interface FuzzSpec {
  commands: string[] | null;
  exclude: string[];
  rounds: number;
  as: ("op" | "player")[];
  invariants: { console: string; matches: string; never: boolean }[];
}

export function parseFuzz(raw: any, invariants: any): FuzzSpec {
  const r = raw === true || raw === null || raw === undefined ? {} : raw;
  if (typeof r !== "object") throw new Error("fuzz must be a mapping (or `fuzz: true`)");
  const as = [r.as ?? ["op", "player"]].flat().map(String);
  for (const a of as) if (a !== "op" && a !== "player") throw new Error(`fuzz.as: "${a}" must be op or player`);
  const rounds = Number(r.rounds ?? 25);
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 500) throw new Error("fuzz.rounds must be a whole number from 1 to 500");
  const inv = [invariants ?? []].flat().map((i: any) => {
    if (!i?.console || !i?.matches) throw new Error("each invariant needs console: and matches:");
    return { console: String(i.console), matches: String(i.matches), never: i.never !== false };
  });
  return {
    commands: r.commands ? [r.commands].flat().map((c: unknown) => String(c).replace(/^\//, "")) : null,
    exclude: [r.exclude ?? []].flat().map((c: unknown) => String(c).replace(/^\//, "")),
    rounds,
    as: as as ("op" | "player")[],
    invariants: inv,
  };
}

type SlotKind = "literal" | "player" | "number" | "item" | "text";
interface Slot {
  kind: SlotKind;
  name: string;
  options: string[];
  optional: boolean;
}
interface Case {
  args: string[];
  negative: boolean; // a number slot named like an amount got a negative value
}

const NUMBER_NAME = /amount|count|number|num|price|cost|qty|quantity|money|coins|level|size|radius|time|seconds|minutes|duration|limit|max|min|value|stack|lives/i;
const PLAYER_NAME = /player|target|name|user|who|to|from|member|owner/i;
const ITEM_NAME = /item|material|block|type/i;
const AMOUNT_NAME = /amount|price|cost|qty|quantity|money|coins|count|value/i;

export function parseUsage(usage: string | null, command: string): Slot[] {
  if (!usage) return [];
  const body = usage.replace(/<command>/g, command).replace(new RegExp(`^/?(${command})\\b`, "i"), "").trim();
  const slots: Slot[] = [];
  const re = /([<[])([^>\]]+)[>\]]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const inner = m[2].trim();
    const optional = m[1] === "[";
    if (inner.includes("|")) {
      slots.push({ kind: "literal", name: inner, options: inner.split("|").map((x) => x.trim()).filter(Boolean), optional });
      continue;
    }
    const kind: SlotKind = PLAYER_NAME.test(inner) && !NUMBER_NAME.test(inner) ? "player" : NUMBER_NAME.test(inner) ? "number" : ITEM_NAME.test(inner) ? "item" : "text";
    slots.push({ kind, name: inner, options: [], optional });
  }
  return slots;
}

const NUMBERS = ["-1", "-50", "0", "-0", "1.5", "NaN", "2147483648", "99999999999999999999", "1e309", "abc"];
const ITEMS = ["not_an_item", "minecraft:air", "AIR", "stone:9999", "DIAMOND"];
const TEXTS = ["x".repeat(300), "§4red§r&l", "ü日本🙂", "../../../etc/passwd", "%s%s%n", "${jndi:ldap://127.0.0.1/a}", "' OR 1=1 --", "\\", "\"", ""];

function shuffle<T>(xs: T[]): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildCases(slots: Slot[], names: { self: string; target: string; offline: string }, rounds: number): Case[] {
  const typical = (s: Slot) => (s.kind === "literal" ? s.options[0] : s.kind === "player" ? names.target : s.kind === "number" ? "10" : s.kind === "item" ? "diamond" : "test");
  const pool = (s: Slot): string[] =>
    s.kind === "literal"
      ? [...s.options, "nonexistent_sub"]
      : s.kind === "player"
        ? [names.target, names.self, names.offline, "nobody_zzq", "@a", "@p", ""]
        : s.kind === "number"
          ? NUMBERS
          : s.kind === "item"
            ? ITEMS
            : [...TEXTS, "-5"];
  const base = slots.map(typical);
  const out: Case[] = [{ args: [], negative: false }, { args: base, negative: false }, { args: [...base, "extra", "-1"], negative: false }];
  for (let i = 0; i < slots.length; i++) {
    out.push({ args: base.slice(0, i), negative: false });
    for (const v of pool(slots[i])) {
      const args = [...base];
      args[i] = v;
      out.push({ args: args.filter((a, k) => a !== "" || k < i), negative: slots[i].kind === "number" && AMOUNT_NAME.test(slots[i].name) && /^-\d/.test(v) });
    }
  }
  const seen = new Set<string>();
  const unique = out.filter((c) => {
    const k = c.args.join(" ");
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const [first, ...rest] = unique;
  const negatives = rest.filter((c) => c.negative);
  const others = shuffle(rest.filter((c) => !c.negative));
  return [first, ...negatives, ...others].slice(0, Math.max(rounds, negatives.length + 1));
}

const ERRORISH = /invalid|must|cannot|can't|can not|not (a|an|enough|found|valid|allowed|online|a number)|error|usage|unknown|positive|greater than|at least|negative|permission|don'?t have|you need|failed|denied|only|incomplete|not found|no such|could not|unable|too (many|few|much|long)/i;
const DENIED = /permission|not allowed|don'?t have access|unknown or incomplete command|unknown command|i'm sorry/i;

interface CommandInfo {
  name: string;
  usage: string | null;
  aliases: string[];
  permission: string | null;
}

export async function runFuzz(ctx: TestContext, spec: FuzzSpec): Promise<void> {
  const pluginName = ctx.pluginName;
  if (!pluginName) throw new Error("fuzz needs a plugin under test (plugin: in hopper.yml)");
  const h = ctx.harness;
  const info = await h.call<{ commands: Record<string, Omit<CommandInfo, "name">> }>("pluginInfo", { name: pluginName });
  const perms = await h.call<{ name: string; default: string }[]>("permissionDefaults", { plugin: pluginName }).catch(() => []);
  const restricted = perms.filter((p) => p.default === "op" || p.default === "false").map((p) => p.name.toLowerCase());
  let commands: CommandInfo[] = Object.entries(info.commands ?? {}).map(([name, c]) => ({ name, usage: c.usage, aliases: [c.aliases ?? []].flat().map(String), permission: c.permission }));
  if (spec.commands) commands = commands.filter((c) => spec.commands!.includes(c.name) || c.aliases.some((a) => spec.commands!.includes(a)));
  commands = commands.filter((c) => !spec.exclude.includes(c.name));
  if (!commands.length) throw new Error(`${pluginName} declares no commands to fuzz`);

  const sfx = Math.random().toString(36).slice(2, 5);
  const names = { op: `fz_op_${sfx}`, player: `fz_pl_${sfx}`, target: `fz_tg_${sfx}`, offline: `fz_of_${sfx}` };
  await ctx.step("fuzz players join", "action", async () => {
    const off = await ctx.addPlayer(names.offline);
    await off.leave();
    await ctx.addPlayer(names.target);
    if (spec.as.includes("op")) {
      await ctx.addPlayer(names.op);
      await h.call("setOp", { player: names.op, value: true });
    }
    if (spec.as.includes("player")) await ctx.addPlayer(names.player);
  });

  const findings: Finding[] = [];
  const seen = new Set<string>();
  const report = async (f: Finding) => {
    const stack = f.kind === "exception" ? (f.message.split("\n").find((l) => /Exception|Error/.test(l) && !/^Command exception/.test(l)) ?? f.message.split("\n")[0]) : "";
    const key = f.kind === "exception" || f.kind === "negative-amount" ? `${f.kind}|${f.command.split(" ")[0]}|${stack}` : `${f.kind}|${f.command.split(" ")[0]}|${f.as}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push(f);
    await ctx.step(`fuzz found ${f.kind}: ${f.command} (as ${f.as})`, "expect", async () => {
      throw new StepFailure(f.message, f.output.length ? f.output : undefined);
    }).catch(() => {});
  };

  let cases = 0;
  for (const cmd of commands) {
    let slots = parseUsage(cmd.usage, cmd.name);
    const opBot = ctx.players.get(spec.as.includes("op") ? names.op : names.player)!;
    if (!slots.some((s) => s.kind === "literal")) {
      const subs = await suggestions(opBot, `/${cmd.name} `);
      const words = subs.filter((s) => !Object.values(names).includes(s) && !/^@/.test(s) && /^[a-z][\w-]*$/i.test(s));
      if (words.length && !slots.length) slots = [{ kind: "literal", name: "sub", options: words.slice(0, 8), optional: false }, { kind: "text", name: "arg", options: [], optional: true }];
      else if (words.length && slots[0]?.kind !== "player") slots[0] = { ...slots[0], kind: "literal", options: words.slice(0, 8) };
    }
    const list = buildCases(slots, { self: names.op, target: names.target, offline: names.offline }, spec.rounds);
    await ctx.step(`fuzz /${cmd.name}: ${list.length} argument sets`, "action", async () => {});
    for (const c of list) {
      const line = `/${[cmd.name, ...c.args].join(" ")}`.trim();
      const answers: Partial<Record<"op" | "player", string[]>> = {};
      for (const as of spec.as) {
        const who = ctx.players.get(as === "op" ? names.op : names.player)!;
        cases++;
        const out = await fire(ctx, who, line, pluginName);
        answers[as] = out.chat;
        if (out.exception) await report({ kind: "exception", command: line, as, message: out.exception, output: out.chat });
        if (out.kicked) {
          if (!/spam/i.test(out.kicked)) await report({ kind: "kick", command: line, as, message: `the server kicked the player: ${out.kicked}`, output: out.chat });
          await who.join().catch(() => {});
        }
        if (out.watchdog) await report({ kind: "watchdog", command: line, as, message: `the main thread stalled: ${out.watchdog}`, output: out.chat });
        const text = out.chat.join(" ");
        if (c.negative && out.chat.length && !ERRORISH.test(text)) {
          await report({ kind: "negative-amount", command: line, as, message: `accepted a negative amount and answered "${text.slice(0, 200)}"`, output: out.chat });
        }
        for (const inv of spec.invariants) {
          for (const p of [names.op, names.player, names.target]) {
            const r = await h.call<{ output: string[] }>("console", { command: inv.console.replace(/\{player\}/g, p) }).catch(() => ({ output: [] as string[] }));
            const hit = r.output.some((l) => textMatches(l, { matches: inv.matches }));
            if (hit === inv.never) await report({ kind: "invariant", command: line, as, message: `after this command, "${inv.console.replace(/\{player\}/g, p)}" printed "${r.output.join(" | ").slice(0, 200)}" (${inv.never ? "must never" : "must always"} match ${inv.matches})`, output: out.chat });
          }
        }
      }
      const op = answers.op?.join(" ") ?? "";
      const pl = answers.player?.join(" ");
      const sub = c.args[0]?.toLowerCase();
      const guarded = !!cmd.permission || restricted.some((n) => n.split(".").includes(cmd.name.toLowerCase()) || (!!sub && /^[a-z]+$/.test(sub) && n.split(".").includes(sub)));
      const usageReply = !!cmd.usage && op.trim() === cmd.usage.replace(/<command>/g, cmd.name).trim();
      if (pl !== undefined && op && guarded && pl === op && !usageReply && !op.startsWith("/") && !ERRORISH.test(op) && !DENIED.test(pl)) {
        await report({ kind: "permission", command: line, as: "player", message: `a player without permissions got the same answer as an operator ("${op.slice(0, 160)}"); ${pluginName} declares ${restricted.join(", ") || cmd.permission}`, output: answers.player ?? [] });
      }
    }
  }
  ctx.robust.findings = findings;
  ctx.record({ kind: "action", player: null, text: `fuzz ran ${cases} commands across ${commands.length} plugin commands, ${findings.length} finding${findings.length === 1 ? "" : "s"}` });
  if (findings.length) throw new StepFailure(`fuzz found ${findings.length} problem${findings.length === 1 ? "" : "s"}: ${findings.map((f) => `${f.kind} ${f.command}`).slice(0, 5).join("; ")}`);
}

async function suggestions(p: Player, text: string): Promise<string[]> {
  try {
    const raw: any[] = await p.bot.tabComplete(text, true, false, 2000);
    return (raw ?? []).map((m) => (typeof m === "string" ? m : (m?.match ?? ""))).map((s) => s.replace(/^\//, "")).filter(Boolean);
  } catch {
    return [];
  }
}

const lastSent = new WeakMap<Player, number>();

async function fire(ctx: TestContext, who: Player, line: string, pluginName: string) {
  // Spigot kicks players that send more than about one command per second.
  const wait = (lastSent.get(who) ?? 0) + 1050 - Date.now();
  if (wait > 0) await sleep(wait);
  lastSent.set(who, Date.now());
  const since = Date.now();
  const logFrom = ctx.logs.length;
  const tlFrom = ctx.timeline.length;
  try {
    await who.command(line);
  } catch (e) {
    return { chat: [], exception: null, kicked: errorMessage(e), watchdog: null };
  }
  let firstAt = 0;
  const deadline = since + 900;
  while (Date.now() < deadline) {
    await sleep(60);
    const n = who.chatSince(since).length;
    if (n && !firstAt) firstAt = Date.now();
    if (firstAt && Date.now() - firstAt > 200) break;
    if (!who.connected) break;
  }
  const chat = who.chatSince(since).map((c) => c.text);
  const errs = ctx.logs.slice(logFrom).filter((x) => x.l.thrown && (x.l.plugin === pluginName || x.l.message.includes(`plugin ${pluginName}`)));
  const thrown = errs.length ? (errs[0].l.thrown ?? "").split("\n") : [];
  const cause = thrown.filter((l) => /^Caused by:/.test(l.trim())).pop();
  const exception = errs.length ? [errs[0].l.message, cause?.trim(), ...thrown.slice(0, 4)].filter(Boolean).join("\n") : null;
  const wd = ctx.timeline.slice(tlFrom).find((e) => e.kind === "log" && e.level === "WATCHDOG");
  return { chat, exception, kicked: !who.connected && who.kicked ? who.kicked.reason : null, watchdog: wd && wd.kind === "log" ? wd.message : null };
}
