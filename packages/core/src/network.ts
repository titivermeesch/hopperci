import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import YAML from "yaml";
import { compareVersions } from "./util.js";
import { findJava } from "./server.js";
import { deepMerge, mergeYamlFile } from "./server-from.js";

export interface NetworkServerSpec {
  name: string;
  plugin: boolean;
  plugins: string[];
  files: Record<string, string | object>;
  properties: Record<string, string | number | boolean>;
  from?: string | null;
}

export type ProxyPlatform = "velocity" | "bungeecord";
export const PROXY_PLATFORMS: ProxyPlatform[] = ["velocity", "bungeecord"];

export interface NetworkSpec {
  proxy: { platform: ProxyPlatform; version: string; plugins: string[]; files: Record<string, string | object>; from?: string | null };
  servers: NetworkServerSpec[];
  default: string;
}

export type Forwarding = "modern" | "legacy";

export function forwardingFor(platform: string, version: string, proxy: ProxyPlatform = "velocity"): Forwarding {
  if (proxy !== "velocity" || platform === "spigot") return "legacy";
  return compareVersions(version, "1.13") >= 0 ? "modern" : "legacy";
}

export function writeBackendForwarding(serverDir: string, version: string, forwarding: Forwarding, secret: string) {
  const modern = compareVersions(version, "1.19") >= 0;
  const global = join(serverDir, "config", "paper-global.yml");
  if (modern) mkdirSync(join(serverDir, "config"), { recursive: true });
  if (forwarding === "legacy") {
    mergeYamlFile(join(serverDir, "spigot.yml"), { settings: { "restart-on-crash": false, bungeecord: true }, stats: { "disable-saving": true } });
    if (modern) mergeYamlFile(global, { proxies: { velocity: { enabled: false }, "bungee-cord": { "online-mode": false } } });
    else mergeYamlFile(join(serverDir, "paper.yml"), { settings: { "bungee-online-mode": false, "velocity-support": { enabled: false } } });
    return;
  }
  mergeYamlFile(join(serverDir, "spigot.yml"), { settings: { bungeecord: false } });
  if (modern) mergeYamlFile(global, { proxies: { velocity: { enabled: true, "online-mode": false, secret } } });
  else mergeYamlFile(join(serverDir, "paper.yml"), { settings: { "velocity-support": { enabled: true, "online-mode": false, secret } } });
}

export function newSecret() {
  return randomBytes(18).toString("base64url");
}

/** Run the proxy once in a scratch folder so it writes its default velocity.toml; cache it per build. */
export function defaultVelocityConfig(jarPath: string, javaMajor: number, cacheDir: string, build: string): string {
  const cached = join(cacheDir, "velocity-config", `${build}.toml`);
  if (existsSync(cached)) return readFileSync(cached, "utf8");
  const scratch = mkdtempSync(join(tmpdir(), "hopper-velocity-"));
  try {
    copyFileSync(jarPath, join(scratch, "velocity.jar"));
    const java = findJava(javaMajor, true);
    const args = ["-jar", "velocity.jar"];
    const run = java
      ? { cmd: java, args }
      : { cmd: "docker", args: ["run", "--rm", "--network", "none", ...(process.getuid ? ["--user", `${process.getuid()}:${process.getgid!()}`] : []), "-e", "HOME=/tmp", "-v", `${scratch}:/v`, "-w", "/v", `eclipse-temurin:${javaMajor}-jre`, "java", ...args] };
    spawnSync(run.cmd, run.args, { cwd: scratch, encoding: "utf8", timeout: 40_000, input: "end\n" });
    const file = join(scratch, "velocity.toml");
    if (!existsSync(file)) throw new Error("Velocity did not write velocity.toml on its first start");
    const text = readFileSync(file, "utf8");
    mkdirSync(join(cacheDir, "velocity-config"), { recursive: true });
    writeFileSync(cached, text);
    return text;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function setKey(toml: string, key: string, value: string): string {
  const re = new RegExp(`^${key}\\s*=.*$`, "m");
  if (!re.test(toml)) throw new Error(`velocity.toml has no "${key}" setting; this Velocity version is not supported yet`);
  return toml.replace(re, `${key} = ${value}`);
}

/** Fill in bind address, backends and forwarding. Every edit must match, or Hopper refuses to run. */
export function renderVelocityConfig(base: string, o: { bind: string; servers: { name: string; address: string }[]; default: string; forwarding: Forwarding }): string {
  let t = base;
  t = setKey(t, "bind", JSON.stringify(o.bind));
  t = setKey(t, "online-mode", "false");
  t = setKey(t, "force-key-authentication", "false");
  t = setKey(t, "player-info-forwarding-mode", JSON.stringify(o.forwarding.toUpperCase()));
  if (/^forwarding-secret-file\s*=/m.test(t)) t = setKey(t, "forwarding-secret-file", JSON.stringify("forwarding.secret"));
  if (/^haproxy-protocol\s*=/m.test(t)) t = setKey(t, "haproxy-protocol", "false");
  const block = /^\[servers\][\s\S]*?(?=^\[(?!servers\])[^\]]+\]\s*$)/m;
  const found = block.exec(t);
  if (!found) throw new Error("velocity.toml has no [servers] section");
  const names = o.servers.map((s) => s.name);
  const kept = [.../^\s*try\s*=\s*\[([^\]]*)\]/m.exec(found[0])?.[1].matchAll(/"([^"]+)"/g) ?? []].map((m) => m[1].toLowerCase());
  const order = kept[0] === o.default && kept.every((n) => names.includes(n)) ? kept : [o.default];
  const servers = ["[servers]", ...o.servers.map((s) => `${s.name} = ${JSON.stringify(s.address)}`), `try = ${JSON.stringify(order)}`, "", ""].join("\n");
  t = t.replace(block, servers);
  const forced = /^\[forced-hosts\][\s\S]*?(?=^\[(?!forced-hosts\])[^\]]+\]\s*$)/m;
  if (forced.test(t)) t = t.replace(forced, "[forced-hosts]\n\n");
  return t;
}

/** BungeeCord / Waterfall config.yml. Bungee fills in every key we leave out. */
export function renderBungeeConfig(o: { bind: string; servers: { name: string; address: string }[]; default: string; base?: string }): string {
  const own = o.base ? (YAML.parse(o.base) ?? {}) : null;
  const cfg = bungeeDefaults(o);
  if (!own) return YAML.stringify(cfg);
  const names = o.servers.map((s) => s.name);
  const prio = [own.listeners?.[0]?.priorities ?? []].flat().map((n) => String(n).toLowerCase());
  const ownServer = (n: string) => Object.entries(own.servers ?? {}).find(([k]) => k.toLowerCase() === n)?.[1] ?? {};
  const listener = {
    ...(own.listeners?.[0] ?? {}),
    ...cfg.listeners[0],
    priorities: prio[0] === o.default && prio.every((n) => names.includes(n)) ? prio : [o.default],
    motd: own.listeners?.[0]?.motd ?? cfg.listeners[0].motd,
  };
  const servers = Object.fromEntries(o.servers.map((s) => [s.name, { ...(ownServer(s.name) as object), address: s.address, restricted: false }]));
  const { listeners: _l, servers: _s, ...rest } = cfg;
  return YAML.stringify({ ...(deepMerge(own, rest) as object), listeners: [listener], servers });
}

function bungeeDefaults(o: { bind: string; servers: { name: string; address: string }[]; default: string }) {
  return {
    listeners: [
      {
        host: o.bind,
        query_port: Number(o.bind.split(":").pop()),
        motd: "hopper test network",
        max_players: 1000,
        priorities: [o.default],
        force_default_server: false,
        forced_hosts: {},
        tab_list: "GLOBAL_PING",
        bind_local_address: true,
        ping_passthrough: false,
        query_enabled: false,
        proxy_protocol: false,
      },
    ],
    servers: Object.fromEntries(o.servers.map((s) => [s.name, { motd: s.name, address: s.address, restricted: false }])),
    online_mode: false,
    ip_forward: true,
    enforce_secure_profile: false,
    prevent_proxy_connections: false,
    connection_throttle: -1,
    connection_throttle_limit: 1000,
    log_commands: false,
    log_pings: false,
    permissions: { default: ["bungeecord.command.server", "bungeecord.command.list"], admin: ["bungeecord.command.alert", "bungeecord.command.end", "bungeecord.command.ip", "bungeecord.command.reload"] },
    groups: {},
  };
}
