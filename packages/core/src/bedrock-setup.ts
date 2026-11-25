import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import YAML from "yaml";
import { download } from "./download.js";
import { freePort } from "./server.js";

const API = "https://download.geysermc.org/v2/projects";

export interface BedrockJars {
  geyser: { version: string; build: number; path: string };
  floodgate: { version: string; build: number; path: string };
}

async function latest(project: "geyser" | "floodgate", cacheDir: string, pin?: { version: string; build: number }) {
  let version = pin?.version;
  let build = pin?.build;
  let sha256: string | undefined;
  let name = `${project}-spigot.jar`;
  if (!version || !build) {
    const res = await fetch(`${API}/${project}/versions/latest/builds/latest`, { headers: { "User-Agent": "hopperci/0.1 (+https://github.com/titivermeesch/hopperci)" } });
    if (!res.ok) throw new Error(`GeyserMC download API: HTTP ${res.status}`);
    const meta: any = await res.json();
    version = String(meta.version);
    build = Number(meta.build);
    sha256 = meta.downloads?.spigot?.sha256;
    name = meta.downloads?.spigot?.name ?? name;
  }
  const path = join(cacheDir, "plugins", `${project}-${version}-${build}-spigot.jar`);
  await download(`${API}/${project}/versions/${version}/builds/${build}/downloads/spigot`, path, sha256);
  return { version: version!, build: build!, path, name };
}

export async function resolveBedrockJars(cacheDir: string): Promise<BedrockJars> {
  const [geyser, floodgate] = await Promise.all([latest("geyser", cacheDir), latest("floodgate", cacheDir)]);
  return { geyser, floodgate };
}

/** The ports written here are placeholders; assignBedrockPort sets the real ones at start time. */
export function installBedrock(serverDir: string, jars: BedrockJars) {
  const plugins = join(serverDir, "plugins");
  copyFileSync(jars.geyser.path, join(plugins, "Geyser-Spigot.jar"));
  copyFileSync(jars.floodgate.path, join(plugins, "floodgate-spigot.jar"));
  mkdirSync(join(plugins, "Geyser-Spigot"), { recursive: true });
  mkdirSync(join(plugins, "floodgate"), { recursive: true });
  const geyserConfig = join(plugins, "Geyser-Spigot", "config.yml");
  const existing = existsSync(geyserConfig) ? YAML.parse(readFileSync(geyserConfig, "utf8")) ?? {} : {};
  writeFileSync(
    geyserConfig,
    YAML.stringify({
      ...existing,
      bedrock: { ...(existing.bedrock ?? {}), address: "127.0.0.1", port: 19132, "webrtc-port": 19133, transport: "both", "clone-remote-port": false, signaling: { mode: "builtin", "stun-discovery": false } },
      java: { ...(existing.java ?? {}), "auth-type": "floodgate" },
      advanced: { ...(existing.advanced ?? {}), bedrock: { ...(existing.advanced?.bedrock ?? {}), "validate-bedrock-login": false } },
      "notify-on-new-bedrock-update": false,
      "log-player-ip-addresses": false,
    }),
  );
  const floodgateConfig = join(plugins, "floodgate", "config.yml");
  const fg = existsSync(floodgateConfig) ? YAML.parse(readFileSync(floodgateConfig, "utf8")) ?? {} : {};
  writeFileSync(floodgateConfig, YAML.stringify({ ...fg, "username-prefix": "", "replace-spaces": true }));
}

export async function assignBedrockPort(serverDir: string, sandboxed: boolean): Promise<number> {
  const file = join(serverDir, "plugins", "Geyser-Spigot", "config.yml");
  if (!existsSync(file)) return 0;
  const doc = YAML.parseDocument(readFileSync(file, "utf8"));
  const port = sandboxed ? 19132 : await freePort();
  const webrtc = sandboxed ? 19133 : await freePort();
  doc.setIn(["bedrock", "address"], sandboxed ? "0.0.0.0" : "127.0.0.1");
  doc.setIn(["bedrock", "port"], port);
  doc.setIn(["bedrock", "webrtc-port"], webrtc);
  writeFileSync(file, doc.toString());
  return port;
}
