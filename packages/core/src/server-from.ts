import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import AdmZip from "adm-zip";
import YAML from "yaml";
import { keepTemplates } from "./services.js";
import { compareVersions } from "./util.js";

export interface Area {
  center: [number, number];
  radius: number;
}
export type Dimension = "overworld" | "nether" | "end";
export type WorldArea = Partial<Record<Dimension, Area>>;

export interface CopyOptions {
  kind: "server" | "proxy";
  keepPlayerData?: boolean;
  exclude?: string[];
  worldArea?: WorldArea | null;
  skipWorlds?: boolean;
  /** Keep root jars and version_history.json (hopper import keeps them for detection and server.jar: from). */
  keepRootFiles?: boolean;
}

export interface CopyStats {
  files: number;
  bytes: number;
  regionsSkipped: number;
}

const SERVER_ROOT_DIRS = new Set(["logs", "crash-reports", "cache", "libraries", "versions", "debug", ".git", ".hopper-templates", "bundler", "timings", "dumps"]);
const SERVER_ROOT_FILES = new Set(["usercache.json", "ops.json", "whitelist.json", "banned-players.json", "banned-ips.json", "eula.txt", "version_history.json", ".console_history", "server.base.properties"]);
const PROXY_ROOT_DIRS = new Set(["logs", "modules", ".git", "cache", "libraries"]);
const PROXY_ROOT_FILES = new Set(["forwarding.secret", "locations.yml", "modules.yml"]);
const PLAYER_DIRS = new Set(["playerdata", "stats", "advancements", "players"]);
const TEXT = /\.(ya?ml|json|properties|toml|conf|hocon|txt|cfg|ini)$/i;
const REGION = /^r\.(-?\d+)\.(-?\d+)\.mca$/;

export function globToRegExp(glob: string): RegExp {
  const g = glob.replace(/^\.?\//, "").replace(/\/$/, "");
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === "*" && g[i + 1] === "*") {
      i++;
      if (g[i + 1] === "/") {
        re += "(?:.*/)?";
        i++;
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(g.includes("/") ? `^${re}(/.*)?$` : `(^|/)${re}(/.*)?$`);
}

export function worldDims(levelName: string): Record<string, Dimension> {
  return { [levelName]: "overworld", [`${levelName}_nether`]: "nether", [`${levelName}_the_end`]: "end" };
}

function regionInArea(file: string, area: Area): boolean {
  const m = REGION.exec(file);
  if (!m) return true;
  const [x, z] = [Number(m[1]), Number(m[2])];
  const [cx, cz] = area.center;
  const r = area.radius;
  return x * 512 <= cx + r && x * 512 + 511 >= cx - r && z * 512 <= cz + r && z * 512 + 511 >= cz - r;
}

/** Copy a server or proxy folder into `dest`, leaving out logs, caches, jars, player lists and (by default) player data. */
export function copyServerFolder(src: string, dest: string, o: CopyOptions): CopyStats {
  if (!existsSync(src) || !statSync(src).isDirectory()) throw new Error(`server folder not found: ${src}`);
  const stats: CopyStats = { files: 0, bytes: 0, regionsSkipped: 0 };
  const excludes = (o.exclude ?? []).map(globToRegExp);
  const levelName = o.kind === "server" ? (readProperties(join(src, "server.properties"))["level-name"] ?? "world") : "";
  const dims = o.kind === "server" ? worldDims(levelName) : {};
  const templates: string[] = [];
  const srcReal = realpathSync(src);
  const seen = new Set<string>([srcReal]);

  const skipRoot = (name: string, dir: boolean) => {
    if (o.keepRootFiles && !dir && (/\.jar$/i.test(name) || name === "version_history.json")) return false;
    if (o.kind === "proxy") return dir ? PROXY_ROOT_DIRS.has(name) : PROXY_ROOT_FILES.has(name) || /\.(jar|log|gz)$/i.test(name);
    if (dir) return SERVER_ROOT_DIRS.has(name) || /backup/i.test(name);
    return SERVER_ROOT_FILES.has(name) || /\.(jar|log|gz|zip|tar)$/i.test(name) || /^hs_err_pid/.test(name);
  };

  const walk = (abs: string, rel: string, world: { name: string; dim?: Dimension } | null) => {
    for (const name of readdirSync(abs)) {
      const a = join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      let st;
      try {
        st = lstatSync(a);
        if (st.isSymbolicLink()) {
          // Follow links only within the server folder, so a planted link can't pull in files from elsewhere.
          const real = realpathSync(a);
          if (real !== srcReal && !real.startsWith(srcReal + sep)) continue;
          st = statSync(real);
          if (st.isDirectory() && seen.has(real)) continue;
        }
        if (st.isDirectory()) seen.add(realpathSync(a));
      } catch {
        continue;
      }
      const dir = st.isDirectory();
      if (!rel && skipRoot(name, dir)) continue;
      if (excludes.some((re) => re.test(r))) continue;
      const parts = r.split("/");
      if (parts[0] === "plugins" && parts.length === 3 && dir && /^logs?$/i.test(name)) continue;
      if (parts[0] === "plugins" && parts.length === 2 && dir && name === ".paper-remapped") continue;
      if (world) {
        if (name === "session.lock") continue;
        if (dir && PLAYER_DIRS.has(name) && parts.length === 2 && !o.keepPlayerData) continue;
        const area = world.dim ? o.worldArea?.[world.dim] : undefined;
        if (area && !dir && /^(region|entities|poi)$/.test(basename(abs)) && !regionInArea(name, area)) {
          stats.regionsSkipped++;
          continue;
        }
      }
      if (dir) {
        let w = world;
        if (!rel && o.kind === "server" && existsSync(join(a, "level.dat"))) {
          if (o.skipWorlds) continue;
          w = { name, dim: dims[name] };
        }
        mkdirSync(join(dest, r), { recursive: true });
        walk(a, r, w);
        continue;
      }
      if (!st.isFile()) continue;
      mkdirSync(join(dest, rel), { recursive: true });
      copyFileSync(a, join(dest, r), constants.COPYFILE_FICLONE);
      stats.files++;
      stats.bytes += st.size;
      if (TEXT.test(name) && st.size < 2_000_000 && readFileSync(a, "utf8").includes("{{services.")) templates.push(r);
    }
  };
  mkdirSync(dest, { recursive: true });
  walk(src, "", null);
  if (templates.length) keepTemplates(dest, templates);
  return stats;
}

export function readProperties(path: string): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line.trim() || /^\s*[#!]/.test(line)) continue;
    const m = /^\s*([^=:\s]+)\s*[=:]\s?(.*)$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function deepMerge(base: unknown, over: unknown): unknown {
  if (!isObj(base) || !isObj(over)) return over;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in base ? deepMerge(base[k], v) : v;
  return out;
}

export function mergeYamlFile(path: string, over: Record<string, unknown>) {
  let base: unknown = {};
  if (existsSync(path)) {
    try {
      base = YAML.parse(readFileSync(path, "utf8"), { uniqueKeys: false, maxAliasCount: -1 }) ?? {};
    } catch (e) {
      throw new Error(`can't parse ${path}: ${(e as Error).message.split("\n")[0]}`);
    }
  }
  writeFileSync(path, YAML.stringify(deepMerge(base, over)));
}

export interface DetectedServer {
  platform: "paper" | "purpur" | "folia" | "spigot" | "custom";
  version: string | null;
  jar: string | null;
  how: string;
}

const KNOWN = /^(paper|purpur|folia|spigot|craftbukkit)-(\d+(?:\.\d+)+)(?:-(?:R0\.1-SNAPSHOT|\d+))?\.jar$/i;

export function detectServer(dir: string): DetectedServer {
  const jars = readdirSync(dir).filter((f) => f.endsWith(".jar") && statSync(join(dir, f)).isFile());
  for (const j of jars) {
    const m = KNOWN.exec(j);
    if (m) return { platform: (m[1].toLowerCase() === "craftbukkit" ? "spigot" : m[1].toLowerCase()) as DetectedServer["platform"], version: m[2], jar: j, how: `jar name ${j}` };
  }
  let version: string | null = null;
  let how = "";
  const vh = join(dir, "version_history.json");
  if (existsSync(vh)) {
    const m = /"currentVersion"\s*:\s*"[^"]*\(MC: (\d+(?:\.\d+)+)\)/.exec(readFileSync(vh, "utf8"));
    if (m) [version, how] = [m[1], "version_history.json"];
  }
  if (!version && existsSync(join(dir, "versions"))) {
    const vs = readdirSync(join(dir, "versions")).filter((v) => /^\d+(\.\d+)+$/.test(v));
    if (vs.length) [version, how] = [vs.sort((a, b) => compareVersions(a, b)).pop()!, "versions/ folder"];
  }
  if (jars.length) {
    const jar = jars.length === 1 ? jars[0] : (jars.find((j) => /server|paper|purpur|spigot|folia/i.test(j)) ?? jars[0]);
    const inner = paperclipName(join(dir, jar));
    if (inner) {
      const m = /^(paper|purpur|folia)-(\d+(?:\.\d+)+)/i.exec(inner);
      if (m) return { platform: m[1].toLowerCase() as DetectedServer["platform"], version: m[2], jar, how: `${jar} contains ${inner}` };
    }
    return { platform: "custom", version, jar, how: `${jar} is not a stock server jar${how ? `; version from ${how}` : ""}` };
  }
  return { platform: "paper", version, jar: null, how: how ? `${how}, no server jar found, assuming Paper` : "nothing found, assuming Paper" };
}

export function paperclipName(jar: string): string | null {
  try {
    const zip = new AdmZip(jar);
    const list = zip.getEntry("META-INF/versions.list");
    if (!list) return zip.getEntry("META-INF/download-context") ? "paperclip" : null;
    const line = list.getData().toString("utf8").trim().split("\n")[0] ?? "";
    return line.split(/\s+/).pop()?.replace(/^.*\//, "") ?? "paperclip";
  } catch {
    return null;
  }
}

export interface DetectedProxy {
  platform: "velocity" | "bungeecord";
  version: string;
  servers: { name: string; address: string }[];
  order: string[];
  how: string;
}

export function isProxyFolder(dir: string): boolean {
  if (existsSync(join(dir, "velocity.toml"))) return true;
  const cfg = join(dir, "config.yml");
  return existsSync(cfg) && /^listeners:/m.test(readFileSync(cfg, "utf8"));
}

export function detectProxy(dir: string): DetectedProxy {
  const jars = readdirSync(dir).filter((f) => f.endsWith(".jar"));
  if (existsSync(join(dir, "velocity.toml"))) {
    const toml = readFileSync(join(dir, "velocity.toml"), "utf8");
    const block = /^\[servers\]([\s\S]*?)(?=^\[[^\]]+\]\s*$|(?![\s\S]))/m.exec(toml)?.[1] ?? "";
    const servers: { name: string; address: string }[] = [];
    let order: string[] = [];
    for (const line of block.split("\n")) {
      const m = /^\s*([A-Za-z0-9_-]+|"[^"]+")\s*=\s*(.+?)\s*$/.exec(line.replace(/\s#.*$/, ""));
      if (!m) continue;
      const key = m[1].replace(/"/g, "");
      if (key === "try") order = [...m[2].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
      else servers.push({ name: key, address: m[2].replace(/^"|"$/g, "") });
    }
    const tryList = /^\s*try\s*=\s*\[([^\]]*)\]/m.exec(block)?.[1];
    if (tryList) order = [...tryList.matchAll(/"([^"]+)"/g)].map((x) => x[1]);
    const j = jars.map((f) => /^velocity-(\d+(?:\.\d+)+(?:-SNAPSHOT)?)-\d+\.jar$/i.exec(f)).find(Boolean);
    return { platform: "velocity", version: j ? j[1] : "latest", servers, order: order.length ? order : servers.slice(0, 1).map((s) => s.name), how: j ? `jar name ${j[0]}` : "no versioned velocity jar, using the latest" };
  }
  const cfg = YAML.parse(readFileSync(join(dir, "config.yml"), "utf8")) ?? {};
  const servers = Object.entries(cfg.servers ?? {}).map(([name, s]: [string, any]) => ({ name, address: String(s?.address ?? "") }));
  const order = [cfg.listeners?.[0]?.priorities ?? []].flat().map(String);
  let version = "latest";
  let how = "BungeeCord build not found in the jar, using the latest";
  for (const j of jars) {
    try {
      const mf = new AdmZip(join(dir, j)).getEntry("META-INF/MANIFEST.MF")?.getData().toString("utf8") ?? "";
      const m = /Implementation-Version:.*BungeeCord.*:(\d+)\s*$/m.exec(mf);
      if (m) [version, how] = [m[1], `${j} manifest, build ${m[1]}`];
    } catch {}
  }
  return { platform: "bungeecord", version, servers, order: order.length ? order : servers.slice(0, 1).map((s) => s.name), how };
}

/** World spawn from level.dat, or null. */
export function readSpawn(worldDir: string): [number, number, number] | null {
  try {
    const root = readNbt(gunzipSync(readFileSync(join(worldDir, "level.dat")))) as any;
    const d = root?.Data ?? root?.[""]?.Data;
    if (!d) return null;
    if (typeof d.SpawnX === "number") return [d.SpawnX, d.SpawnY, d.SpawnZ];
    const pos = d.spawn?.pos;
    if (pos && pos.length === 3) return [pos[0], pos[1], pos[2]];
  } catch {}
  return null;
}

function readNbt(buf: Buffer): unknown {
  let i = 0;
  const str = () => {
    const n = buf.readUInt16BE(i);
    i += 2;
    const s = buf.toString("utf8", i, i + n);
    i += n;
    return s;
  };
  const payload = (t: number): unknown => {
    switch (t) {
      case 1: return buf.readInt8(i++);
      case 2: i += 2; return buf.readInt16BE(i - 2);
      case 3: i += 4; return buf.readInt32BE(i - 4);
      case 4: i += 8; return Number(buf.readBigInt64BE(i - 8));
      case 5: i += 4; return buf.readFloatBE(i - 4);
      case 6: i += 8; return buf.readDoubleBE(i - 8);
      case 7: { const n = buf.readInt32BE(i); i += 4 + n; return null; }
      case 8: return str();
      case 9: {
        const et = buf.readInt8(i++);
        const n = buf.readInt32BE(i);
        i += 4;
        const out = [];
        for (let k = 0; k < n; k++) out.push(payload(et));
        return out;
      }
      case 10: {
        const o: Record<string, unknown> = {};
        for (;;) {
          const ct = buf.readInt8(i++);
          if (ct === 0) return o;
          const name = str();
          o[name] = payload(ct);
        }
      }
      case 11: { const n = buf.readInt32BE(i); i += 4; const out = []; for (let k = 0; k < n; k++) { out.push(buf.readInt32BE(i)); i += 4; } return out; }
      case 12: { const n = buf.readInt32BE(i); i += 4 + n * 8; return null; }
      default: throw new Error(`bad NBT tag ${t}`);
    }
  };
  const t = buf.readInt8(i++);
  str();
  return payload(t);
}
