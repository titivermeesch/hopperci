import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";

/** "5s" | "1.5s" | "200ms" | "20t" | number (ms) -> milliseconds. A tick is 50 ms. */
export function parseDuration(value: unknown, fallbackMs: number): number {
  if (value === undefined || value === null || value === "") return fallbackMs;
  if (typeof value === "number") return value;
  const m = String(value).trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|t|m)?$/);
  if (!m) throw new Error(`Invalid duration "${value}" (use 5s, 200ms, 20t or 1m)`);
  const n = Number(m[1]);
  switch (m[2]) {
    case "ms":
      return n;
    case "t":
      return n * 50;
    case "m":
      return n * 60_000;
    case "s":
    default:
      return n * 1000;
  }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function runId(): string {
  const d = new Date();
  const stamp = d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
  return `${stamp}-${randomBytes(3).toString("hex")}`;
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(path).on("data", (c) => h.update(c)).on("end", resolve).on("error", reject);
  });
  return h.digest("hex");
}

export function stripColors(s: string): string {
  return s.replace(/§[0-9a-fk-orx]/gi, "");
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export type Vec3Like = { x: number; y: number; z: number; world?: string };

/** [x,y,z] | {x,y,z,world?} -> Vec3Like */
export function toLocation(v: unknown, what = "location"): Vec3Like {
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((n) => typeof n === "number")) {
    return { x: v[0], y: v[1], z: v[2], ...(typeof v[3] === "string" ? { world: v[3] } : {}) };
  }
  if (v && typeof v === "object" && "x" in v && "y" in v && "z" in v) {
    const o = v as Record<string, unknown>;
    return { x: Number(o.x), y: Number(o.y), z: Number(o.z), ...(o.world ? { world: String(o.world) } : {}) };
  }
  throw new Error(`Invalid ${what}: ${JSON.stringify(v)} (use [x, y, z] or {x, y, z})`);
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Normalize an item/material name: "Diamond Sword" / "minecraft:diamond_sword" -> "diamond_sword". */
export function itemKey(s: string): string {
  return s.trim().toLowerCase().replace(/^minecraft:/, "").replace(/\s+/g, "_");
}
