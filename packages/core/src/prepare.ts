import { installClient } from "./camera/client.js";
import { hasCameraLogin } from "./camera/auth.js";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import YAML from "yaml";
import type { Platform, Project } from "./config.js";
import { listTestFiles } from "./config.js";
import { javaForVersion, resolvePlugin, resolveServerJar } from "./download.js";
import { copyServerFolder, detectServer, mergeYamlFile, paperclipName, readProperties } from "./server-from.js";
import { readPluginMeta } from "./plugin-meta.js";
import { compareVersions, runId as newRunId, sha256File } from "./util.js";
import { versionProperties } from "./compat.js";
import { patchServer } from "./server.js";
import { keepTemplates, type ServiceSpec } from "./services.js";
import { installBedrock, resolveBedrockJars, type BedrockJars } from "./bedrock-setup.js";
import { defaultVelocityConfig, forwardingFor, newSecret, writeBackendForwarding, type Forwarding, type ProxyPlatform } from "./network.js";
import { readLock, writeLock, type LockFile } from "./lock.js";
import { prepareUpgrades, withCompat } from "./compat-suites.js";
import { clockNeeded, installClockAgent } from "./clock.js";

const require = createRequire(import.meta.url);

export interface PreparedCell {
  key: string;
  platform: Platform;
  version: string;
  build: string;
  javaMajor: number;
  botVersion: string; // protocol version the bots speak
  viaVersion: boolean; // ViaVersion/ViaBackwards installed to bridge bot <-> server
  serverDir: string; // relative to runDir; the default backend in a network
  compat?: { set: string; plugins: string[] };
  network?: {
    default: string;
    servers: { name: string; serverDir: string }[];
    forwarding: Forwarding;
    proxy: { dir: string; javaMajor: number; version: string; build: string; platform: ProxyPlatform };
  };
}

/** Serializable description of a run, written to <runDir>/prepared.json. Paths are relative to runDir. */
export interface PreparedRun {
  id: string;
  project: string;
  plugin: { name: string; version: string; file: string } | null;
  testsDir: string; // relative
  testFiles: string[];
  memory: string;
  timeoutMs: number;
  failOnPluginErrors: boolean | "all";
  uniqueNames: boolean;
  world: "flat" | "void" | "normal" | "custom";
  services: ServiceSpec[];
  isolation: "run" | "file";
  retries: number;
  screenshots: "failures" | "steps" | "off";
  video: "off" | "failures" | "all";
  camera?: Record<string, string>; // cell key -> client version installed in the cache
  /** Network backends and whether they carry the plugin under test. */
  networkPlugin?: Record<string, boolean>;
  ignoreLogs: string[];
  failOnWatchdog: boolean;
  bedrock?: boolean;
  upgrades?: Record<string, string>; // upgrade.from spec -> jar path relative to runDir
    cells: PreparedCell[];
  preparedAt: string;
}

export interface PrepareOptions {
  runDir?: string; // default <project>/.hopper/runs/<id>
  cacheDir?: string; // default ~/.cache/hopper
  onProgress?: (msg: string) => void;
  /** Ignore hopper.lock and re-resolve everything (then rewrite the lock). */
  updateLock?: boolean;
  /** Do not write hopper.lock (the agent sandbox). */
  readOnlyLock?: boolean;
}

export const DEFAULT_CACHE = process.env.HOPPER_CACHE ?? join(homedir(), ".cache", "hopper");

export function harnessJarPath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "assets", "hopper-harness.jar");
}

/** Highest Minecraft version the bot library can speak, and whether it can speak `version` directly. */
export function botVersionFor(version: string): { botVersion: string; via: boolean } {
  const mcData = require("minecraft-data");
  const supported: string[] = mcData.supportedVersions.pc;
  const direct = mcData(version);
  if (direct) return { botVersion: direct.version.minecraftVersion, via: false };
  const newest = [...supported].sort(compareVersions).pop()!;
  if (compareVersions(version, newest) > 0) return { botVersion: newest, via: true };
  throw new Error(`Minecraft ${version} is not supported by the bot client`);
}

const BASE_PROPERTIES: Record<string, string | number | boolean> = {
  "online-mode": false,
  "white-list": false,
  "enforce-whitelist": false,
  "enforce-secure-profile": false,
  "server-ip": "127.0.0.1",
  motd: "hopper test server",
  "spawn-protection": 0,
  "view-distance": 4,
  "simulation-distance": 4,
  "generate-structures": false,
  difficulty: "peaceful",
  "spawn-monsters": false,
  "spawn-animals": false,
  "spawn-npcs": false,
  "allow-flight": true,
  "max-players": 1000,
  "enable-command-block": true,
  "sync-chunk-writes": false,
  "level-seed": "hopper",
  "level-name": "world",
  "player-idle-timeout": 0,
  "enable-rcon": false,
  "enable-query": false,
  "pause-when-empty-seconds": -1,
};

export async function prepareRun(project: Project, opts: PrepareOptions = {}): Promise<{ runDir: string; prepared: PreparedRun }> {
  const log = opts.onProgress ?? (() => {});
  const cacheDir = opts.cacheDir ?? DEFAULT_CACHE;
  const id = newRunId();
  const runDir = opts.runDir ?? join(project.dir, ".hopper", "runs", id);
  mkdirSync(runDir, { recursive: true });

  const harness = harnessJarPath();
  if (!existsSync(harness)) throw new Error(`Harness jar missing at ${harness}. Run "pnpm harness" to build it.`);

  let plugin: PreparedRun["plugin"] = null;
  if (project.pluginPath) {
    if (!existsSync(project.pluginPath)) throw new Error(`Plugin jar not found: ${project.pluginPath} (build it first, or fix "plugin:" in hopper.yml)`);
    const meta = readPluginMeta(project.pluginPath);
    plugin = { name: meta.name, version: meta.version, file: basename(project.pluginPath) };
  }

  // Tests travel with the run so the sandbox does not need the project dir.
  const testFiles = listTestFiles(project.testsDir);
  const useClock = clockNeeded(project.clock, project.testsDir);
  if (existsSync(project.testsDir)) cpSync(project.testsDir, join(runDir, "tests"), { recursive: true });
  else mkdirSync(join(runDir, "tests"), { recursive: true });

  const lockPath = join(project.dir, "hopper.lock");
  const lock: LockFile = opts.updateLock ? { servers: {}, plugins: {} } : readLock(lockPath);
  const cells: PreparedCell[] = [];
  const cameraVersions: Record<string, string> = {};
  if (project.bedrock && project.network) throw new Error("bedrock: true works on single servers; Hopper does not set up Geyser on a proxy yet");
  let bedrockJars: BedrockJars | null = null;
  for (const platform of project.platforms) {
    for (const [versionSpec, compat] of withCompat(project.versions, project.compat ?? [])) {
      const extra = compat?.plugins ?? [];
      log(`resolving ${platform} ${versionSpec}`);
      const lockKey = `${platform} ${versionSpec}`;
      const jar = platform === "custom" ? await customServerJar(project, versionSpec, lock.servers[lockKey]) : await resolveServerJar(platform, versionSpec, cacheDir, lock.servers[lockKey]);
      lock.servers[lockKey] = { version: jar.version, build: jar.build, sha256: jar.sha256 };
      const key = `${platform}-${jar.version}${compat ? `+${compat.name}` : ""}`;
      if (cells.some((c) => c.key === key)) continue;
      const { botVersion, via } = botVersionFor(jar.version);
      if (via) log(`${key}: bots speak ${botVersion}, adding ViaVersion + ViaBackwards`);
      const viaDeps = via ? ["hangar:ViaVersion/ViaVersion", "hangar:ViaVersion/ViaBackwards"] : [];
      const installDeps = async (dir: string, specs: string[], mcVersion: string) => {
        for (const spec of specs) {
          log(`${key}: plugin ${spec}`);
          if (!/^(modrinth|hangar|url|spigot):/.test(spec)) {
            const p = await resolvePlugin(spec, mcVersion, cacheDir);
            copyFileSync(p.path, join(dir, "plugins", basename(p.path)));
            continue;
          }
          const depKey = `${spec} on ${mcVersion}`;
          const locked = lock.plugins[depKey];
          const p = await resolvePlugin(locked?.pinned ?? spec, mcVersion, cacheDir);
          const sha = await sha256File(p.path);
          if (locked && locked.sha256 !== sha) throw new Error(`${spec}: downloaded jar does not match the sha256 in hopper.lock (run with --update-lock if the change is expected)`);
          lock.plugins[depKey] = { pinned: p.pinned, sha256: sha };
          copyFileSync(p.path, join(dir, "plugins", basename(p.path)));
        }
      };
      const buildBackend = async (rel: string, b: { plugin: boolean; plugins: string[]; files: Record<string, string | object>; properties: Record<string, unknown>; from?: string | null }) => {
        const dir = join(runDir, rel);
        rmSync(dir, { recursive: true, force: true });
        if (b.from) {
          const t0 = Date.now();
          const st = copyServerFolder(b.from, dir, { kind: "server", keepPlayerData: project.keepPlayerData, exclude: project.exclude, worldArea: project.worldArea, skipWorlds: project.world !== "imported" });
          log(`${key}: copied ${relative(project.dir, b.from) || "."} (${st.files} files, ${(st.bytes / 1048576).toFixed(0)} MB${st.regionsSkipped ? `, ${st.regionsSkipped} region files outside worldArea left out` : ""}) in ${Date.now() - t0} ms`);
        }
        mkdirSync(join(dir, "plugins"), { recursive: true });
        const imported = new Set(readdirSync(join(dir, "plugins")).filter((f) => f.endsWith(".jar")));
        copyFileSync(jar.path, join(dir, "server.jar"));
        copyFileSync(harness, join(dir, "plugins", "HopperHarness.jar"));
        if (b.plugin && project.pluginPath) copyFileSync(project.pluginPath, join(dir, "plugins", basename(project.pluginPath)));
        await installDeps(dir, [...b.plugins, ...viaDeps], jar.version);
        if (project.bedrock) {
          if (!via) await installDeps(dir, ["hangar:ViaVersion/ViaVersion"], jar.version);
          log(`${key}: installing Geyser and Floodgate`);
          installBedrock(dir, (bedrockJars ??= await resolveBedrockJars(cacheDir)));
        }
        if (imported.size) dropReplacedPlugins(join(dir, "plugins"), imported, (m) => log(`${key}: ${m}`));
        writeServerFiles(dir, project, jar.version, b.files, b.properties, !!b.from);
        if (useClock) installClockAgent(dir, project.clock);
        if (platform !== "spigot" && (platform !== "custom" || paperclipName(jar.path))) {
          log(`${key}: patching server jar`);
          await patchServer(dir, jar.javaMajor, join(cacheDir, "patched"), `${platform}-${jar.build}`);
        }
      };

      let network: PreparedCell["network"];
      let serverRel: string;
      if (!project.network) {
        serverRel = join("cells", key.replace(/\+/g, "_"), "server");
        await buildBackend(serverRel, { plugin: true, plugins: [...project.plugins, ...extra], files: project.files, properties: {}, from: project.from });
      } else {
        const net = project.network;
        const forwarding = forwardingFor(platform, jar.version, net.proxy.platform);
        const secret = newSecret();
        const servers: { name: string; serverDir: string }[] = [];
        for (const b of net.servers) {
          const rel = join("cells", key.replace(/\+/g, "_"), "servers", b.name);
          await buildBackend(rel, { plugin: b.plugin, plugins: [...project.plugins, ...extra, ...b.plugins], files: { ...project.files, ...b.files }, properties: b.properties, from: b.from ?? project.from });
          writeBackendForwarding(join(runDir, rel), jar.version, forwarding, secret);
          servers.push({ name: b.name, serverDir: rel });
        }
        const proxyPlatform = net.proxy.platform;
        log(`${key}: resolving ${proxyPlatform} ${net.proxy.version}`);
        const pjarKey = `${proxyPlatform} ${net.proxy.version}`;
        const pjar = await resolveServerJar(proxyPlatform as unknown as Platform, net.proxy.version, cacheDir, lock.servers[pjarKey]);
        lock.servers[pjarKey] = { version: pjar.version, build: pjar.build, sha256: pjar.sha256 };
        const proxyRel = join("cells", key.replace(/\+/g, "_"), "proxy");
        const proxyDir = join(runDir, proxyRel);
        rmSync(proxyDir, { recursive: true, force: true });
        if (net.proxy.from) copyServerFolder(net.proxy.from, proxyDir, { kind: "proxy", exclude: project.exclude });
        mkdirSync(join(proxyDir, "plugins"), { recursive: true });
        copyFileSync(pjar.path, join(proxyDir, "proxy.jar"));
        if (proxyPlatform === "velocity") {
          writeFileSync(join(proxyDir, "forwarding.secret"), secret);
          const imported = join(proxyDir, "velocity.toml");
          writeFileSync(join(proxyDir, "velocity.base.toml"), existsSync(imported) ? readFileSync(imported, "utf8") : defaultVelocityConfig(pjar.path, pjar.javaMajor, cacheDir, pjar.build));
        } else if (existsSync(join(proxyDir, "config.yml"))) {
          renameSync(join(proxyDir, "config.yml"), join(proxyDir, "config.base.yml"));
        }
        await installDeps(proxyDir, net.proxy.plugins, pjar.version);
        writeFiles(proxyDir, project, net.proxy.files);
        network = { default: net.default, servers, forwarding, proxy: { dir: proxyRel, javaMajor: pjar.javaMajor, version: pjar.version, build: pjar.build, platform: proxyPlatform } };
        serverRel = servers.find((s) => s.name === net.default)!.serverDir;
      }
      log(`${key}: ready (java ${jar.javaMajor})`);
      if ((project.screenshots !== "off" || project.video !== "off") && hasCameraLogin()) {
        try {
          await installClient(jar.version, cacheDir, log);
          cameraVersions[key] = jar.version;
        } catch (e) {
          log(`${key}: camera client unavailable: ${(e as Error).message}`);
        }
      }
      cells.push({ key, platform, version: jar.version, build: jar.build, javaMajor: jar.javaMajor, botVersion, viaVersion: via, serverDir: serverRel, ...(network ? { network } : {}), ...(compat ? { compat: { set: compat.name, plugins: compat.plugins } } : {}) });
    }
  }

  const upgrades = cells.length ? await prepareUpgrades(project.dir, project.testsDir, testFiles, runDir, cells[0].version, cacheDir, log) : {};
  if (!opts.readOnlyLock) writeLock(lockPath, lock);

  const prepared: PreparedRun = {
    id,
    project: project.name,
    plugin,
    testsDir: "tests",
    testFiles,
    memory: project.memory,
    timeoutMs: project.timeoutMs,
    failOnPluginErrors: project.failOnPluginErrors,
    uniqueNames: project.uniqueNames,
    services: project.services,
    isolation: project.isolation,
    retries: project.retries,
    screenshots: project.screenshots,
    video: project.video,
    camera: cameraVersions,
    ...(Object.keys(upgrades).length ? { upgrades } : {}),
    ...(project.network ? { networkPlugin: Object.fromEntries(project.network.servers.map((b) => [b.name, b.plugin])) } : {}),
    world: ["flat", "void", "normal"].includes(project.world) ? (project.world as "flat" | "void" | "normal") : project.world === "imported" && !project.from && project.network?.servers.some((s) => !s.from) ? "normal" : "custom",
    ignoreLogs: project.ignoreLogs,
    failOnWatchdog: project.failOnWatchdog,
    bedrock: project.bedrock,
    cells,
    preparedAt: new Date().toISOString(),
  };
  writeFileSync(join(runDir, "prepared.json"), JSON.stringify(prepared, null, 2));
  return { runDir, prepared };
}

/** Settings Hopper needs whatever the imported server.properties says. */
const REQUIRED_PROPERTIES: Record<string, string | number | boolean> = {
  "online-mode": false,
  "white-list": false,
  "enforce-whitelist": false,
  "enforce-secure-profile": false,
  "server-ip": "127.0.0.1",
  "enable-rcon": false,
  "enable-query": false,
  "prevent-proxy-connections": false,
  "player-idle-timeout": 0,
  "pause-when-empty-seconds": -1,
};

async function customServerJar(project: Project, version: string, locked?: { version: string; build: string; sha256: string }) {
  let path = project.serverJar!;
  if (path === "from") {
    const d = project.from ? detectServer(project.from) : null;
    if (!d?.jar) throw new Error("server.jar: from, but server.from has no jar in its root folder");
    path = join(project.from!, d.jar);
  }
  if (!existsSync(path)) throw new Error(`server.jar not found: ${relative(project.dir, path)}`);
  const sha256 = await sha256File(path);
  if (locked && locked.sha256 !== sha256) throw new Error(`server.jar ${basename(path)} does not match the sha256 in hopper.lock (run with --update-lock if you changed the jar)`);
  return { platform: "custom" as Platform, version, build: `custom-${sha256.slice(0, 12)}`, javaMajor: javaForVersion(version), path, sha256 };
}

function writeServerFiles(serverDir: string, project: Project, version: string, files: Record<string, string | object>, properties: Record<string, unknown>, imported = false) {
  writeFileSync(join(serverDir, "eula.txt"), "eula=true\n");
  const own = imported ? readProperties(join(serverDir, "server.properties")) : {};
  for (const k of ["server-port", "rcon.password", "rcon.port", "query.port"]) delete own[k];
  rmSync(join(serverDir, "server.properties"), { force: true });
  const props: Record<string, unknown> = { ...BASE_PROPERTIES, ...own, ...(imported ? REQUIRED_PROPERTIES : {}) };
  if (project.world === "flat") {
    if (compareVersions(version, "1.13") < 0) {
      props["level-type"] = "FLAT";
      props["generator-settings"] = "3;minecraft:bedrock,2*minecraft:dirt,minecraft:grass;1;";
    } else {
      props["level-type"] = compareVersions(version, "1.19") < 0 ? "flat" : "minecraft\\:flat";
      // 1.18+ worlds start at y=-64; 64 stone layers put the surface at y=4 like older versions.
      const deep = compareVersions(version, "1.18") >= 0;
      props["generator-settings"] = JSON.stringify({
        layers: [
          { block: "minecraft:bedrock", height: 1 },
          ...(deep ? [{ block: "minecraft:stone", height: 64 }] : []),
          { block: "minecraft:dirt", height: 2 },
          { block: "minecraft:grass_block", height: 1 },
        ],
        biome: "minecraft:plains",
      }).replace(/:/g, "\\:");
    }
  } else if (project.world === "void") {
    props["level-type"] = "minecraft\\:flat";
    props["generator-settings"] = JSON.stringify({ layers: [{ block: "minecraft:barrier", height: 1 }], biome: "minecraft:the_void" }).replace(/:/g, "\\:");
  } else if (project.world === "imported") {
    if (!imported) props["level-name"] = "world";
  } else if (project.world !== "normal") {
    if (!existsSync(project.world)) throw new Error(`server.world folder not found: ${project.world}`);
    cpSync(project.world, join(serverDir, "world"), { recursive: true });
  }
  Object.assign(props, versionProperties(version), project.properties, properties);
  writeFileSync(join(serverDir, "server.base.properties"), Object.entries(props).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");

  // Bots join from one IP in quick succession; the default throttle would reject them.
  mergeYamlFile(join(serverDir, "bukkit.yml"), { settings: { "connection-throttle": -1, "query-plugins": false }, "auto-updater": { enabled: false } });
  mergeYamlFile(join(serverDir, "spigot.yml"), { settings: { "restart-on-crash": false, bungeecord: false }, stats: { "disable-saving": true } });
  if (existsSync(join(serverDir, "config", "paper-global.yml"))) mergeYamlFile(join(serverDir, "config", "paper-global.yml"), { proxies: { velocity: { enabled: false }, "bungee-cord": { "online-mode": false } } });
  if (existsSync(join(serverDir, "paper.yml"))) mergeYamlFile(join(serverDir, "paper.yml"), { settings: { "velocity-support": { enabled: false } } });

  writeFiles(serverDir, project, files);
}

function writeFiles(serverDir: string, project: Project, files: Record<string, string | object>) {
  for (const [target, src] of Object.entries(files)) {
    const dest = join(serverDir, target);
    mkdirSync(dirname(dest), { recursive: true });
    if (typeof src === "string") {
      if (!existsSync(src)) throw new Error(`files: source not found: ${relative(project.dir, src)}`);
      cpSync(src, dest, { recursive: true });
    } else {
      writeFileSync(dest, /\.json$/.test(target) ? JSON.stringify(src, null, 2) : YAML.stringify(src));
    }
  }
  keepTemplates(serverDir, Object.keys(files));
}

/** Remove imported jars that Hopper installed a copy of (the plugin under test, the harness, dependencies), so the server can't load the stale one. */
function dropReplacedPlugins(pluginsDir: string, imported: Set<string>, log: (m: string) => void) {
  const nameOf = (f: string) => {
    try {
      return readPluginMeta(join(pluginsDir, f)).name.toLowerCase();
    } catch {
      return null;
    }
  };
  const jars = readdirSync(pluginsDir).filter((f) => f.endsWith(".jar"));
  const installed = new Set(jars.filter((f) => !imported.has(f)).map(nameOf).filter(Boolean));
  for (const f of jars) {
    if (!imported.has(f)) continue;
    const n = nameOf(f);
    if (n && installed.has(n)) {
      rmSync(join(pluginsDir, f));
      log(`replaced the imported ${f} with the jar Hopper installs`);
    }
  }
}
