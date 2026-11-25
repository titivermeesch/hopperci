import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import YAML from "yaml";
import { resolvePlugin } from "./download.js";

export interface CompatSet {
  name: string;
  plugins: string[];
}

export const POPULAR: Record<string, string[]> = {
  essentials: ["modrinth:essentialsx"],
  luckperms: ["modrinth:luckperms"],
  vault: ["spigot:34315"],
  placeholderapi: ["hangar:HelpChat/PlaceholderAPI"],
  worldguard: ["modrinth:worldedit", "modrinth:worldguard"],
  protocollib: ["hangar:dmulloy2/ProtocolLib"],
};

const isLocal = (spec: string) => !/^(modrinth|hangar|url|spigot):/.test(spec);

/**
 * compat:
 *   popular                                   # every set in POPULAR
 *   essentials: [modrinth:essentialsx]
 *   luckperms: { plugins: [modrinth:luckperms], versions: [v5.4.141, v5.3.0] }   # one set per version
 */
export function parseCompat(raw: unknown, dir: string): CompatSet[] {
  if (raw === undefined || raw === null || raw === false) return [];
  const entries: [string, unknown][] = [];
  const addPopular = () => entries.push(...Object.entries(POPULAR));
  if (raw === "popular") addPopular();
  else if (Array.isArray(raw)) {
    for (const r of raw) {
      if (r === "popular") addPopular();
      else if (typeof r === "string" && POPULAR[r]) entries.push([r, POPULAR[r]]);
      else if (r && typeof r === "object") entries.push(...Object.entries(r));
      else throw new Error(`compat: unknown entry ${JSON.stringify(r)} (use popular, a preset name, or name: [plugins])`);
    }
  } else if (typeof raw === "object") entries.push(...Object.entries(raw as object));
  else throw new Error("compat must be popular, a list, or a mapping of name: [plugins]");

  const local = (p: string) => {
    if (!isLocal(p)) return p;
    const full = resolve(dir, p);
    const rel = relative(dir, full);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`compat plugin "${p}" is outside the project directory`);
    return full;
  };
  const sets: CompatSet[] = [];
  for (const [name, v] of entries) {
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/.test(name)) throw new Error(`compat set name "${name}" must be lowercase letters, digits, - or _`);
    if (v === null || v === undefined) {
      if (!POPULAR[name]) throw new Error(`compat: "${name}" is not a preset; give it a plugin list`);
      sets.push({ name, plugins: POPULAR[name] });
      continue;
    }
    const spec = Array.isArray(v) || typeof v === "string" ? { plugins: [v].flat() } : (v as { plugins?: unknown; versions?: unknown });
    const plugins = [spec.plugins ?? POPULAR[name] ?? []].flat().map(String).map(local);
    if (!plugins.length) throw new Error(`compat set "${name}" has no plugins`);
    const versions = [spec.versions ?? []].flat().map(String);
    if (!versions.length) sets.push({ name, plugins });
    else for (const ver of versions) sets.push({ name: `${name}-${ver.replace(/[^a-z0-9_.-]/gi, "")}`.toLowerCase(), plugins: [`${plugins[0].replace(/@.*$/, "")}@${ver}`, ...plugins.slice(1)] });
  }
  const seen = new Set<string>();
  for (const s of sets) {
    if (seen.has(s.name)) throw new Error(`compat set "${s.name}" is listed twice`);
    seen.add(s.name);
  }
  return sets;
}

/** The matrix gains one column per set, next to the plain server (null). */
export function withCompat<T>(items: T[], sets: CompatSet[]): [T, CompatSet | null][] {
  return items.flatMap((i) => [[i, null] as [T, CompatSet | null], ...sets.map((s) => [i, s] as [T, CompatSet])]);
}

/** Every `upgrade.from` in the YAML tests, fetched into <runDir>/upgrades so execute works offline. */
export async function prepareUpgrades(projectDir: string, testsDir: string, testFiles: string[], runDir: string, mcVersion: string, cacheDir: string, log: (m: string) => void): Promise<Record<string, string>> {
  const specs = new Set<string>();
  for (const f of testFiles) {
    if (!/\.ya?ml$/.test(f)) continue;
    try {
      const doc = YAML.parse(readFileSync(join(testsDir, f), "utf8"));
      for (const t of Array.isArray(doc?.tests) ? doc.tests : [doc]) if (t?.upgrade?.from) specs.add(String(t.upgrade.from));
    } catch {
      // invalid files are reported when tests load
    }
  }
  const out: Record<string, string> = {};
  if (!specs.size) return out;
  mkdirSync(join(runDir, "upgrades"), { recursive: true });
  let i = 0;
  for (const spec of specs) {
    log(`upgrade test: fetching ${spec}`);
    let src: string;
    if (isLocal(spec)) {
      src = resolve(projectDir, spec);
      const rel = relative(projectDir, src);
      if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`upgrade.from "${spec}" is outside the project directory`);
      if (!existsSync(src)) throw new Error(`upgrade.from "${spec}" not found`);
    } else src = (await resolvePlugin(spec, mcVersion, cacheDir)).path;
    const rel = join("upgrades", `${i++}.jar`);
    copyFileSync(src, join(runDir, rel));
    out[spec] = rel;
  }
  return out;
}
