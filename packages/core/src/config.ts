import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import YAML from "yaml";
import { parseDuration } from "./util.js";
import { parseServices, type ServiceSpec } from "./services.js";
import { PROXY_PLATFORMS, type NetworkSpec, type ProxyPlatform } from "./network.js";
import { parseCompat, type CompatSet } from "./compat-suites.js";
import type { Area, Dimension, WorldArea } from "./server-from.js";

export type Platform = "paper" | "folia" | "purpur" | "spigot" | "custom";
export const PLATFORMS: Platform[] = ["paper", "folia", "purpur", "spigot", "custom"];

export interface Project {
  dir: string; // absolute project dir
  name: string;
  platforms: Platform[];
  versions: string[]; // may contain "latest"
  memory: string;
  properties: Record<string, string | number | boolean>;
  world: string; // flat | void | normal | path
  pluginPath: string | null; // absolute; resolved glob
  build: string | null;
  plugins: string[]; // dependency specs
  files: Record<string, string | object>; // server path -> local abs path or inline yaml object
  testsDir: string; // absolute
  timeoutMs: number;
  /** true: the plugin under test only; "all": any plugin or the server. */
  failOnPluginErrors: boolean | "all";
  /** server.from: an existing server folder used as the base of every server. */
  from: string | null;
  keepPlayerData: boolean;
  exclude: string[];
  worldArea: WorldArea | null;
  /** server.jar: a custom server jar (absolute path), or "from" for the jar in server.from. */
  serverJar: string | null;
  /** Give bots a random suffix per test so offline-mode UUIDs (and plugin data) never carry over. */
  uniqueNames: boolean;
  /** Regexes for log lines that never fail a test (third-party noise). */
  ignoreLogs: string[];
  /** Fail the running test when Paper's watchdog reports a main-thread stall. */
  failOnWatchdog: boolean;
  /** Install Geyser + Floodgate so `bedrock:` players can join. */
  bedrock: boolean;
  /** Start value of the wall clock plugins see (ISO date-time), or null for real time. */
  clock: string | null;
  services: ServiceSpec[];
  network: NetworkSpec | null;
  compat: CompatSet[];
  isolation: "run" | "file";
  retries: number;
  screenshots: "failures" | "steps" | "off";
  video: "off" | "failures" | "all";
  configFile: string;
}

export interface LoadOptions {
  configFile?: string; // default hopper.yml in dir
  pluginPath?: string; // override `plugin`
  platforms?: string[];
  versions?: string[];
}

export class ConfigError extends Error {}

export function loadProject(dirArg: string, opts: LoadOptions = {}): Project {
  const dir = resolve(dirArg);
  const configFile = resolve(dir, opts.configFile ?? "hopper.yml");
  if (!existsSync(configFile)) throw new ConfigError(`No hopper.yml found in ${dir}. Run "hopper init" first.`);
  let raw: any;
  try {
    raw = YAML.parse(readFileSync(configFile, "utf8")) ?? {};
  } catch (e) {
    throw new ConfigError(`hopper.yml is not valid YAML: ${(e as Error).message}`);
  }
  const server = raw.server ?? {};
  const list = (v: unknown, fallback: string[]): string[] =>
    v === undefined || v === null ? fallback : (Array.isArray(v) ? v : [v]).map((x) => String(x));

  const platforms = (opts.platforms ?? list(server.platform, ["paper"])).map((p) => p.toLowerCase());
  for (const p of platforms) {
    if (!PLATFORMS.includes(p as Platform)) throw new ConfigError(`server.platform "${p}" is not supported (use ${PLATFORMS.join(", ")})`);
  }
  const versions = opts.versions ?? list(server.version, ["latest"]);

  const pluginSpec: string | undefined = opts.pluginPath ?? raw.plugin;
  const pluginPath = pluginSpec ? resolvePluginGlob(dir, pluginSpec) : null;

  const dirReal = existsSync(dir) ? realpathSync(dir) : dir;
  const inside = (p: string, what: string) => {
    const rel = existsSync(p) ? relative(dirReal, realpathSync(p)) : relative(dir, p);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new ConfigError(`${what} "${p}" is outside the project directory`);
    return p;
  };
  const resolveFiles = (rawFiles: Record<string, unknown>) => {
    const out: Record<string, string | object> = {};
    for (const [target, src] of Object.entries(rawFiles ?? {})) {
      if (target.includes("..") || target.startsWith("/")) throw new ConfigError(`files: "${target}" must be a relative path inside the server`);
      out[target] = typeof src === "string" ? inside(resolve(dir, src), `files.${target}`) : (src as object);
    }
    return out;
  };
  const files = resolveFiles(raw.files as Record<string, unknown>);

  const plugins = list(raw.plugins, []).map((p) => (isLocalSpec(p) ? resolve(dir, p) : p));

  const folder = (v: unknown, what: string) => {
    const p = inside(resolve(dir, String(v)), what);
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new ConfigError(`${what} folder not found: ${relative(dir, p) || "."}`);
    return p;
  };
  const from = server.from ? folder(server.from, "server.from") : null;
  const serverJar = server.jar === "from" ? "from" : server.jar ? inside(resolve(dir, String(server.jar)), "server.jar") : null;
  if (serverJar === "from" && !from) throw new ConfigError("server.jar: from needs server.from");
  if (platforms.includes("custom")) {
    if (!serverJar) throw new ConfigError("server.platform: custom needs server.jar");
    if (versions.includes("latest")) throw new ConfigError("server.platform: custom needs server.version, the Minecraft version the jar runs");
  } else if (serverJar && !opts.platforms) throw new ConfigError("server.jar needs server.platform: custom");
  const network = parseNetwork(raw.network, (f) => resolveFiles(f), (p) => (isLocalSpec(p) ? inside(resolve(dir, p), "plugins entry") : p), folder);
  for (const p of plugins) if (p.startsWith("/")) inside(p, "plugins entry");
  if (pluginPath && !opts.pluginPath) inside(pluginPath, "plugin");

  return {
    dir,
    name: String(raw.name ?? basename(dir)),
    platforms: platforms as Platform[],
    versions,
    memory: String(server.memory ?? "2G"),
    properties: server.properties ?? {},
    world: typeof server.world === "string" && !["flat", "void", "normal"].includes(server.world) ? inside(resolve(dir, server.world), "server.world") : String(server.world ?? (from || network?.servers.some((s) => s.from) ? "imported" : "flat")),
    pluginPath,
    build: raw.build ? String(raw.build) : null,
    plugins,
    files,
    testsDir: inside(resolve(dir, String(raw.tests ?? "hopper/tests")), "tests"),
    timeoutMs: parseDuration(raw.timeout, 5000),
    failOnPluginErrors: raw.failOnPluginErrors === false ? false : raw.failOnPluginErrors === "all" ? "all" : raw.failOnPluginErrors === true || pluginSpec ? true : "all",
    from,
    keepPlayerData: server.keepPlayerData === true,
    exclude: list(server.exclude, []),
    worldArea: parseWorldArea(server.worldArea),
    serverJar,
    uniqueNames: raw.uniqueNames !== false,
    // Paper's update check fails without internet and on builds Paper no longer tracks.
    ignoreLogs: ["Error while parsing version", ...list(raw.ignoreLogs, [])],
    failOnWatchdog: raw.failOnWatchdog !== false,
    bedrock: raw.bedrock === true,
    clock: raw.clock ? String(raw.clock) : null,
    services: (() => {
      try {
        return parseServices(raw.services);
      } catch (e) {
        throw new ConfigError((e as Error).message);
      }
    })(),
    network,
    compat: (() => {
      try {
        return parseCompat(raw.compat, dir);
      } catch (e) {
        throw new ConfigError((e as Error).message);
      }
    })(),
    isolation: raw.isolation === "file" ? "file" : raw.isolation === undefined || raw.isolation === "run" ? "run" : (() => { throw new ConfigError('isolation must be "run" or "file"'); })(),
    retries: Math.max(0, Math.min(5, Number(raw.retries ?? 0) || 0)),
    screenshots: raw.screenshots === "off" || raw.screenshots === false ? "off" : raw.screenshots === "steps" ? "steps" : "failures",
    video: raw.video === "all" || raw.video === true ? "all" : raw.video === "failures" ? "failures" : "off",
    configFile,
  };
}

function parseWorldArea(v: any): WorldArea | null {
  if (!v) return null;
  const one = (a: any, what: string): Area => {
    const c = a?.center ?? [0, 0];
    if (!Array.isArray(c) || c.length !== 2 || !c.every((n: unknown) => Number.isFinite(Number(n))) || !(Number(a?.radius) > 0)) throw new ConfigError(`${what} needs center: [x, z] and a radius in blocks`);
    return { center: [Number(c[0]), Number(c[1])], radius: Number(a.radius) };
  };
  if (v.radius !== undefined) {
    const a = one(v, "server.worldArea");
    return { overworld: a, nether: a, end: a };
  }
  const out: WorldArea = {};
  for (const [k, a] of Object.entries(v)) {
    if (!["overworld", "nether", "end"].includes(k)) throw new ConfigError(`server.worldArea.${k}: use overworld, nether or end`);
    out[k as Dimension] = one(a, `server.worldArea.${k}`);
  }
  return out;
}

function parseNetwork(raw: any, resolveFiles: (f: any) => Record<string, string | object>, resolvePlugin: (p: string) => string, folder: (v: unknown, what: string) => string): NetworkSpec | null {
  if (!raw) return null;
  const proxy = raw.proxy ?? {};
  const platform = String(proxy.platform ?? "velocity").toLowerCase() as ProxyPlatform;
  if ((platform as string) === "waterfall") throw new ConfigError("Waterfall reached end of life and can no longer download its own command modules; use bungeecord or velocity");
  if (!PROXY_PLATFORMS.includes(platform)) throw new ConfigError(`network.proxy.platform "${platform}" is not supported (use ${PROXY_PLATFORMS.join(", ")})`);
  const entries = Object.entries(raw.servers ?? {});
  if (!entries.length) throw new ConfigError("network.servers needs at least one server");
  const servers = entries.map(([name, s]: [string, any]) => {
    if (!/^[a-z][a-z0-9_-]{0,30}$/.test(name)) throw new ConfigError(`network server name "${name}" must be lowercase letters, digits, - or _`);
    return {
      name,
      plugin: s?.plugin !== false,
      plugins: [s?.plugins ?? []].flat().map((p: unknown) => resolvePlugin(String(p))),
      files: resolveFiles(s?.files ?? {}),
      properties: s?.properties ?? {},
      from: s?.from ? folder(s.from, `network.servers.${name}.from`) : null,
    };
  });
  const def = String(raw.default ?? servers[0].name);
  if (!servers.some((s) => s.name === def)) throw new ConfigError(`network.default "${def}" is not one of the servers`);
  return {
    proxy: { platform, version: String(proxy.version ?? "latest"), plugins: [proxy.plugins ?? []].flat().map((p: unknown) => resolvePlugin(String(p))), files: resolveFiles(proxy.files ?? {}), from: proxy.from ? folder(proxy.from, "network.proxy.from") : null },
    servers,
    default: def,
  };
}

function isLocalSpec(spec: string): boolean {
  return !/^(modrinth|hangar|url|spigot|private):/.test(spec);
}

/** Supports a single "*" wildcard in the file name part; newest match wins. */
export function resolvePluginGlob(dir: string, spec: string): string | null {
  const full = resolve(dir, spec);
  if (!full.includes("*")) return existsSync(full) ? full : full; // missing file reported at prepare time
  const folder = dirname(full);
  const re = new RegExp("^" + basename(full).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
  if (!existsSync(folder)) return null;
  const matches = readdirSync(folder)
    .filter((f) => re.test(f) && !/-(sources|javadoc)\.jar$/.test(f))
    .map((f) => join(folder, f))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return matches[0] ?? null;
}

/** Files under testsDir, relative, sorted. */
export function listTestFiles(testsDir: string): string[] {
  if (!existsSync(testsDir)) return [];
  const out: string[] = [];
  const walk = (d: string, rel: string) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      const r = rel ? `${rel}/${f}` : f;
      if (statSync(p).isDirectory()) walk(p, r);
      else if (/\.(ya?ml|test\.ts|test\.js|test\.mjs)$/.test(f)) out.push(r);
    }
  };
  walk(testsDir, "");
  return out;
}
