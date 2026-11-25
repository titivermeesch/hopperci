// Adds boss bar, tab list, nametag, hologram, particle, sound and SQL checks to Expectations and a `hud`
// recorder to Player without growing those classes' files.
import { Expectations, TestContext, describeMatch, textMatches, type TextMatch } from "./context.js";
import { componentText } from "./bot.js";
import type { HudState } from "./hud.js";
import type { ServiceAddress, ServiceSpec } from "./services.js";
import { toLocation, type Vec3Like } from "./util.js";

declare module "./bot.js" {
  interface Player {
    hud?: HudState;
  }
}

declare module "./context.js" {
  interface TestContext {
    services?: Record<string, ServiceAddress>;
    serviceSpecs?: ServiceSpec[];
  }
  interface Expectations {
    bossbar(player: PlayerRef, o: TextMatch & { title?: string; progress?: { min?: number; max?: number }; color?: string; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    tablist(player: PlayerRef, o: { header?: string | TextMatch; footer?: string | TextMatch; has?: string; lacks?: string; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    nametag(player: PlayerRef, o: TextMatch & { of: string; prefix?: string; suffix?: string; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    hologram(o: TextMatch & { near: { at: any; radius?: number }; player?: PlayerRef; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    particle(player: PlayerRef, o: { type: string; near?: { at: any; radius?: number }; count?: number; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    sound(player: PlayerRef, o: { name: string; near?: { at: any; radius?: number }; timeoutMs?: number; not?: boolean; withinMs?: number }): Promise<void>;
    sql(o: SqlCheck): Promise<void>;
  }
}

type PlayerRef = string | { name: string };
const pname = (p: PlayerRef) => (typeof p === "string" ? p : p.name);

const asMatch = (v: string | TextMatch | undefined): TextMatch | null => (v === undefined ? null : typeof v === "string" ? { contains: v } : v);
const hasMatch = (m: TextMatch) => m.contains !== undefined || m.equals !== undefined || m.matches !== undefined;
const near = (p: { x: number; y: number; z: number }, n?: { at: any; radius?: number }) => {
  if (!n) return true;
  const c = toLocation(n.at);
  return Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) <= (n.radius ?? 8);
};

function hudOf(ctx: TestContext, player: PlayerRef): HudState {
  const p = ctx.player(pname(player));
  if (!p.hud) throw new Error(`${p.name} has no HUD recorder`);
  return p.hud;
}

const proto = Expectations.prototype as any;
const ctxOf = (e: Expectations): TestContext => (e as any).ctx;
const opt = (o: any) => ({ timeoutMs: o?.timeoutMs, not: o?.not, withinMs: o?.withinMs });

proto.bossbar = function (this: Expectations, player: PlayerRef, o: any) {
  const ctx = ctxOf(this);
  const m: TextMatch = o.title !== undefined ? asMatch(o.title)! : o;
  const parts = [hasMatch(m) ? `title ${describeMatch(m)}` : null, o.progress ? `progress ${o.progress.min ?? 0}-${o.progress.max ?? 1}` : null, o.color ? `color ${o.color}` : null].filter(Boolean);
  return ctx.assert(`expect.bossbar ${pname(player)} ${parts.join(" ")}`.trim(), () => {
    const bars = [...hudOf(ctx, player).bars.values()];
    const hit = bars.find(
      (b) =>
        (!hasMatch(m) || textMatches(b.title, m)) &&
        (!o.progress || (b.progress >= (o.progress.min ?? 0) - 1e-6 && b.progress <= (o.progress.max ?? 1) + 1e-6)) &&
        (!o.color || b.color === String(o.color).toLowerCase()),
    );
    return hit
      ? { ok: true, message: `boss bar "${hit.title}" at ${Math.round(hit.progress * 100)}%` }
      : { ok: false, actual: bars, message: bars.length ? `no boss bar matches; ${pname(player)} sees ${bars.map((b) => `"${b.title}" ${Math.round(b.progress * 100)}% ${b.color}`).join(", ")}` : `${pname(player)} sees no boss bar` };
  }, opt(o));
};

proto.tablist = function (this: Expectations, player: PlayerRef, o: any) {
  const ctx = ctxOf(this);
  const header = asMatch(o.header);
  const footer = asMatch(o.footer);
  const parts = [header ? `header ${describeMatch(header)}` : null, footer ? `footer ${describeMatch(footer)}` : null, o.has ? `has ${o.has}` : null, o.lacks ? `lacks ${o.lacks}` : null].filter(Boolean);
  return ctx.assert(`expect.tablist ${pname(player)} ${parts.join(" ")}`, () => {
    const p = ctx.player(pname(player));
    const t = hudOf(ctx, player).tablist;
    const names = Object.keys(p.bot.players ?? {});
    const fails: string[] = [];
    if (header && !textMatches(t.header, header)) fails.push(`header is "${t.header}"`);
    if (footer && !textMatches(t.footer, footer)) fails.push(`footer is "${t.footer}"`);
    if (o.has && !names.some((n) => n.toLowerCase() === String(o.has).toLowerCase())) fails.push(`${o.has} is not listed`);
    if (o.lacks && names.some((n) => n.toLowerCase() === String(o.lacks).toLowerCase())) fails.push(`${o.lacks} is listed`);
    return fails.length ? { ok: false, actual: { header: t.header, footer: t.footer, players: names }, message: fails.join(", ") } : { ok: true, message: "tab list matches" };
  }, opt(o));
};

proto.nametag = function (this: Expectations, player: PlayerRef, o: any) {
  const ctx = ctxOf(this);
  const full: TextMatch = { contains: o.contains, equals: o.equals, matches: o.matches };
  return ctx.assert(`expect.nametag ${pname(player)} sees ${o.of}${o.prefix ? ` prefix "${o.prefix}"` : ""}${o.suffix ? ` suffix "${o.suffix}"` : ""}${hasMatch(full) ? ` ${describeMatch(full)}` : ""}`, () => {
    const bot = ctx.player(pname(player)).bot;
    const team = bot.teamMap?.[o.of];
    const ChatMessage = (ctx.player(pname(player)) as any).ChatMessage;
    const prefix = team ? componentText(ChatMessage, team.prefix?.json ?? team.prefix?.toString?.() ?? "") : "";
    const suffix = team ? componentText(ChatMessage, team.suffix?.json ?? team.suffix?.toString?.() ?? "") : "";
    const shown = `${prefix}${o.of}${suffix}`;
    const fails: string[] = [];
    if (o.prefix !== undefined && !prefix.includes(String(o.prefix))) fails.push(`prefix is "${prefix}"`);
    if (o.suffix !== undefined && !suffix.includes(String(o.suffix))) fails.push(`suffix is "${suffix}"`);
    if (hasMatch(full) && !textMatches(shown, full)) fails.push(`nametag reads "${shown}"`);
    return fails.length ? { ok: false, actual: { prefix, suffix, team: team?.team ?? null }, message: `${o.of}: ${fails.join(", ")}` } : { ok: true, message: `nametag reads "${shown}"` };
  }, opt(o));
};

/** Text a client sees on entities near a point: custom names and text display contents from entity metadata. */
function clientHolograms(bot: any, ChatMessage: any, n: { at: any; radius?: number }): string[] {
  const out: string[] = [];
  for (const e of Object.values(bot.entities as Record<string, any>)) {
    if (!e?.position || e === bot.entity || e.type === "player") continue;
    if (!near(e.position, { at: n.at, radius: n.radius ?? 5 })) continue;
    for (const v of Object.values(e.metadata ?? {})) {
      if (v === null || v === undefined || typeof v === "number" || typeof v === "boolean") continue;
      if (typeof v === "object" && ("itemId" in (v as any) || "blockId" in (v as any) || "x" in (v as any) || "present" in (v as any))) continue;
      const t = componentText(ChatMessage, v).trim();
      if (t && /[\p{L}\p{N}]/u.test(t) && !/^\{.*\}$/.test(t) && t !== "[object Object]") out.push(t);
    }
  }
  return out;
}

proto.hologram = function (this: Expectations, o: any) {
  const ctx = ctxOf(this);
  const c = toLocation(o.near?.at);
  const m: TextMatch = o;
  return ctx.assert(`expect.hologram near ${c.x} ${c.y} ${c.z} ${describeMatch(m)}`, async () => {
    const players = o.player ? [ctx.player(pname(o.player))] : [...ctx.players.values()].filter((p) => p.connected);
    const seen: string[] = [];
    for (const p of players) seen.push(...clientHolograms(p.bot, (p as any).ChatMessage, o.near));
    const client = seen.find((t) => textMatches(t, m));
    if (client) return { ok: true, message: `a player sees "${client}"` };
    try {
      const server = await ctx.harness.call<{ text: string }[]>("holograms", { location: c, radius: o.near?.radius ?? 5 });
      const hit = server.find((h) => textMatches(h.text, m));
      if (hit) return { ok: true, message: `"${hit.text}" floats there` };
      seen.push(...server.map((h) => h.text));
    } catch {
      // older harness or region not loaded; the client view is enough
    }
    return { ok: false, actual: [...new Set(seen)], message: seen.length ? `no floating text ${describeMatch(m)}; saw ${[...new Set(seen)].map((s) => `"${s}"`).join(", ")}` : "no floating text near that point" };
  }, opt(o));
};

proto.particle = function (this: Expectations, player: PlayerRef, o: any) {
  const ctx = ctxOf(this);
  const want = String(o.type).toLowerCase().replace(/^minecraft:/, "");
  const min = o.count ?? 1;
  return ctx.assert(`expect.particle ${pname(player)} ${want}${o.count ? ` x${o.count}` : ""}`, () => {
    const seen = hudOf(ctx, player).particles.filter((p) => p.at >= ctx.mark && near(p, o.near));
    const n = seen.filter((p) => p.name.toLowerCase() === want).reduce((s, p) => s + p.count, 0);
    return n >= min ? { ok: true, message: `${n} ${want} particles` } : { ok: false, actual: [...new Set(seen.map((p) => p.name))], message: `${pname(player)} saw ${n} ${want} particles${seen.length ? `; other particles: ${[...new Set(seen.map((p) => p.name))].slice(0, 8).join(", ")}` : ""}` };
  }, opt(o));
};

proto.sound = function (this: Expectations, player: PlayerRef, o: any) {
  const ctx = ctxOf(this);
  const want = String(o.name).toLowerCase().replace(/^minecraft:/, "");
  return ctx.assert(`expect.sound ${pname(player)} ${want}`, () => {
    const heard = hudOf(ctx, player).sounds.filter((s) => s.at >= ctx.mark && near(s, o.near));
    const hit = heard.find((s) => s.name.toLowerCase().includes(want) || s.name.toLowerCase().replace(/[._]/g, "") === want.replace(/[._]/g, ""));
    return hit ? { ok: true, message: `heard ${hit.name}` } : { ok: false, actual: [...new Set(heard.map((s) => s.name))], message: `${pname(player)} heard no ${want}${heard.length ? `; heard ${[...new Set(heard.map((s) => s.name))].slice(0, 8).join(", ")}` : ""}` };
  }, opt(o));
};

export interface SqlCheck {
  service: string;
  query: string;
  params?: unknown[];
  database?: string;
  user?: string;
  password?: string;
  equals?: unknown[][];
  rows?: number;
  contains?: string;
  timeoutMs?: number;
  not?: boolean;
  withinMs?: number;
}

function sqlKind(spec: ServiceSpec): "mysql" | "postgres" {
  const img = spec.image.toLowerCase();
  if (img.includes("postgres") || img.includes("postgis") || img.includes("timescale")) return "postgres";
  if (img.includes("mysql") || img.includes("mariadb") || img.includes("percona")) return "mysql";
  throw new Error(`service ${spec.name} (${spec.image}) is not MySQL, MariaDB or Postgres`);
}

export async function sqlQuery(ctx: TestContext, o: SqlCheck): Promise<unknown[][]> {
  const spec = ctx.serviceSpecs?.find((s) => s.name === o.service);
  const addr = ctx.services?.[o.service];
  if (!spec || !addr) throw new Error(`unknown service "${o.service}" (services: ${(ctx.serviceSpecs ?? []).map((s) => s.name).join(", ") || "none"})`);
  const env = spec.env;
  if (sqlKind(spec) === "postgres") {
    const pg = (await import("pg")).default;
    const user = o.user ?? env.POSTGRES_USER ?? "postgres";
    const client = new pg.Client({ host: addr.host, port: addr.port, user, password: o.password ?? env.POSTGRES_PASSWORD, database: o.database ?? env.POSTGRES_DB ?? user });
    await client.connect();
    try {
      const r = await client.query({ text: o.query, values: o.params ?? [], rowMode: "array" });
      return r.rows as unknown[][];
    } finally {
      await client.end().catch(() => {});
    }
  }
  const mysql = await import("mysql2/promise");
  const conn = await mysql.createConnection({
    host: addr.host,
    port: addr.port,
    user: o.user ?? env.MYSQL_USER ?? env.MARIADB_USER ?? "root",
    password: o.password ?? env.MYSQL_PASSWORD ?? env.MARIADB_PASSWORD ?? env.MYSQL_ROOT_PASSWORD ?? env.MARIADB_ROOT_PASSWORD,
    database: o.database ?? env.MYSQL_DATABASE ?? env.MARIADB_DATABASE,
    rowsAsArray: true,
  });
  try {
    const [rows] = await conn.query(o.query, o.params ?? []);
    return Array.isArray(rows) ? (rows as unknown[][]) : [];
  } finally {
    await conn.end().catch(() => {});
  }
}

const cell = (v: unknown) => (v instanceof Date ? v.toISOString() : Buffer.isBuffer(v) ? v.toString("utf8") : v === null ? "null" : String(v));

proto.sql = function (this: Expectations, o: SqlCheck) {
  const ctx = ctxOf(this);
  const what = o.equals ? ` equals ${JSON.stringify(o.equals)}` : o.rows !== undefined ? ` returns ${o.rows} rows` : o.contains !== undefined ? ` contains "${o.contains}"` : "";
  return ctx.assert(`expect.sql ${o.service}: ${o.query}${what}`, async () => {
    const rows = await sqlQuery(ctx, o);
    const flat = rows.map((r) => (Array.isArray(r) ? r : [r]).map(cell));
    if (o.equals) {
      const want = o.equals.map((r) => (Array.isArray(r) ? r : [r]).map(cell));
      const ok = JSON.stringify(want) === JSON.stringify(flat);
      return ok ? { ok: true, message: "rows match" } : { ok: false, actual: flat, message: `query returned ${JSON.stringify(flat).slice(0, 300)}` };
    }
    if (o.rows !== undefined) return flat.length === o.rows ? { ok: true, message: `${flat.length} rows` } : { ok: false, actual: flat.length, message: `query returned ${flat.length} rows, expected ${o.rows}` };
    if (o.contains !== undefined) {
      const hit = flat.some((r) => r.some((c) => c.toLowerCase().includes(String(o.contains).toLowerCase())));
      return hit ? { ok: true, message: `found "${o.contains}"` } : { ok: false, actual: flat.slice(0, 10), message: `no value contains "${o.contains}"` };
    }
    return flat.length > 0 ? { ok: true, message: `${flat.length} rows` } : { ok: false, actual: [], message: "query returned no rows" };
  }, opt(o));
};

export async function sqlStep(ctx: TestContext, o: SqlCheck) {
  return ctx.step(`sql ${o.service}: ${o.query}`, "action", async () => {
    const rows = await sqlQuery(ctx, o);
    ctx.record({ kind: "console", command: `sql ${o.service}: ${o.query}`, output: rows.slice(0, 20).map((r) => (Array.isArray(r) ? r : [r]).map(cell).join(" | ")) });
  });
}

export type { Vec3Like };
