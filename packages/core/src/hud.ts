import { componentText } from "./bot.js";

const BAR_COLORS = ["pink", "blue", "red", "green", "yellow", "purple", "white"];
const MAX_KEEP = 2000;

export interface HudState {
  bars: Map<string, { title: string; progress: number; color: string }>;
  tablist: { header: string; footer: string };
  particles: { name: string; x: number; y: number; z: number; count: number; at: number }[];
  sounds: { name: string; x: number; y: number; z: number; at: number }[];
}

export function attachHud(bot: any, ChatMessage: any): HudState {
  const hud: HudState = { bars: new Map(), tablist: { header: "", footer: "" }, particles: [], sounds: [] };
  const text = (v: unknown) => componentText(ChatMessage, (v as any)?.json ?? v);
  const bar = (b: any) => {
    if (!b) return;
    const title = text(b.title?.json ?? b.title);
    hud.bars.set(String(b.entityUUID ?? b.uuid ?? title), { title, progress: Number(b.health ?? 0), color: typeof b.color === "number" ? BAR_COLORS[b.color] ?? String(b.color) : String(b.color ?? "").toLowerCase() });
  };
  bot.on("bossBarCreated", bar);
  bot.on("bossBarUpdated", bar);
  bot.on("bossBarDeleted", (b: any) => b && hud.bars.delete(String(b.entityUUID ?? b.uuid)));
  bot._client.on("playerlist_header", () =>
    setImmediate(() => {
      hud.tablist = { header: text(bot.tablist?.header?.json ?? bot.tablist?.header), footer: text(bot.tablist?.footer?.json ?? bot.tablist?.footer) };
    }),
  );
  const keep = <T>(list: T[], item: T) => {
    list.push(item);
    if (list.length > MAX_KEEP) list.splice(0, list.length - MAX_KEEP);
  };
  bot.on("particle", (p: any) =>
    keep(hud.particles, { name: String(p.name ?? p.id).replace(/^minecraft:/, ""), x: p.position?.x, y: p.position?.y, z: p.position?.z, count: Math.max(1, Number(p.count) || 1), at: Date.now() }),
  );
  bot.on("soundEffectHeard", (name: string, pos: any) => keep(hud.sounds, { name: String(name).replace(/^minecraft:/, ""), x: pos?.x, y: pos?.y, z: pos?.z, at: Date.now() }));
  bot.on("hardcodedSoundEffectHeard", (id: number, _cat: unknown, pos: any) => {
    const name = bot.registry?.sounds?.[id]?.name ?? `sound#${id}`;
    keep(hud.sounds, { name: String(name).replace(/^minecraft:/, ""), x: pos?.x, y: pos?.y, z: pos?.z, at: Date.now() });
  });
  return hud;
}
