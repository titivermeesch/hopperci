import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createHash } from "node:crypto";
import type { Platform } from "./config.js";
import { compareVersions, sha256File } from "./util.js";

const UA = "hopperci/0.1 (+https://github.com/titivermeesch/hopperci)";

async function getJson(url: string): Promise<any> {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

/** Atomic; verifies sha256 when given. */
export async function download(url: string, dest: string, sha256?: string): Promise<string> {
  if (existsSync(dest) && (!sha256 || (await sha256File(dest)) === sha256)) return dest;
  mkdirSync(join(dest, ".."), { recursive: true });
  const res = await fetch(url, { headers: { "User-Agent": UA }, redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Download failed: ${url} -> HTTP ${res.status}`);
  const type = res.headers.get("content-type") ?? "";
  if (type.includes("text/html")) throw new Error(`Download of ${url} returned a web page, not a jar (external or premium resource?)`);
  const tmp = `${dest}.part`;
  const hash = createHash("sha256");
  const body = Readable.fromWeb(res.body as any);
  body.on("data", (c) => hash.update(c));
  await pipeline(body, createWriteStream(tmp));
  const got = hash.digest("hex");
  if (sha256 && got !== sha256) {
    rmSync(tmp, { force: true });
    throw new Error(`Checksum mismatch for ${url}`);
  }
  renameSync(tmp, dest);
  return dest;
}

export interface ServerJar {
  platform: Platform;
  version: string; // resolved concrete version
  build: string;
  javaMajor: number;
  path: string;
}

export function javaForVersion(v: string): number {
  if (compareVersions(v, "26") >= 0) return 25;
  if (compareVersions(v, "1.20.5") >= 0) return 21;
  if (compareVersions(v, "1.17") >= 0) return 17;
  return 8;
}

const STABLE = /^\d+(\.\d+)+$/;

/** `pin` (from hopper.lock) fixes the exact version and build. */
export async function resolveServerJar(platform: Platform, versionSpec: string, cacheDir: string, pin?: { version: string; build: string; sha256?: string }): Promise<ServerJar & { sha256: string }> {
  if (pin) versionSpec = pin.version;
  if (platform === "spigot") {
    let version = pin?.version ?? versionSpec;
    if (version === "latest") version = (await resolveServerJar("paper", "latest", cacheDir)).version;
    const path = await buildSpigot(version, cacheDir);
    return { platform, version, build: `${version}-buildtools`, javaMajor: javaForVersion(version), path, sha256: await sha256File(path) };
  }
  if ((platform as string) === "bungeecord") {
    const jenkins = "https://hub.spigotmc.org/jenkins/job/BungeeCord";
    const build = pin ? pin.build : versionSpec === "latest" ? String((await getJson(`${jenkins}/lastSuccessfulBuild/api/json?tree=number`)).number) : versionSpec;
    if (!/^\d+$/.test(build)) throw new Error(`bungeecord version must be "latest" or a Jenkins build number, got "${build}"`);
    const path = join(cacheDir, "servers", `bungeecord-${build}.jar`);
    await download(`${jenkins}/${build}/artifact/bootstrap/target/BungeeCord.jar`, path, pin?.sha256);
    return { platform, version: build, build, javaMajor: 21, path, sha256: await sha256File(path) };
  }
  if (platform === "purpur") {
    const meta = await getJson("https://api.purpurmc.org/v2/purpur");
    const versions: string[] = meta.versions;
    const version = versionSpec === "latest" ? versions[versions.length - 1] : versionSpec;
    if (!versions.includes(version)) throw new Error(`Purpur has no build for ${version}`);
    const build = pin ? pin.build.split("-").pop()! : String((await getJson(`https://api.purpurmc.org/v2/purpur/${version}/latest`)).build);
    const path = join(cacheDir, "servers", `purpur-${version}-${build}.jar`);
    await download(`https://api.purpurmc.org/v2/purpur/${version}/${build}/download`, path, pin?.sha256);
    return { platform, version, build: `${version}-${build}`, javaMajor: javaForVersion(version), path, sha256: await sha256File(path) };
  }
  // paper + folia share the Fill v3 API
  const base = `https://fill.papermc.io/v3/projects/${platform}`;
  let version = versionSpec;
  if (versionSpec === "latest") {
    const proj = await getJson(base);
    const all: string[] = Object.values(proj.versions as Record<string, string[]>).flat();
    const stable = all.filter((v) => STABLE.test(v));
    // Newest version that actually has a stable build.
    stable.sort((a, b) => compareVersions(b, a));
    version = stable[0];
  }
  let vmeta: any;
  try {
    vmeta = await getJson(`${base}/versions/${version}`);
  } catch {
    throw new Error(`${platform} has no version ${version}`);
  }
  const minimum = Number(vmeta.version?.java?.version?.minimum) || javaForVersion(version);
  const javaMajor = (platform as string) === "velocity" ? Math.max(minimum, 17) : minimum === 16 ? 17 : minimum;
  const b = await getJson(`${base}/versions/${version}/builds/${pin ? pin.build.split("-").pop() : "latest"}`);
  const dl = b.downloads?.["server:default"];
  if (!dl) throw new Error(`${platform} ${version}: no server download in latest build`);
  const path = join(cacheDir, "servers", dl.name);
  if (pin?.sha256 && dl.checksums?.sha256 && pin.sha256 !== dl.checksums.sha256) throw new Error(`${platform} ${version} build ${b.id}: checksum differs from hopper.lock`);
  await download(dl.url, path, dl.checksums?.sha256);
  return { platform, version, build: `${version}-${b.id}`, javaMajor, path, sha256: dl.checksums?.sha256 ?? (await sha256File(path)) };
}

export interface ResolvedPlugin {
  spec: string;
  /** Spec with the exact version, for hopper.lock. */
  pinned: string;
  name: string;
  path: string;
}

/** Resolve a dependency spec (modrinth:, hangar:, url:, spigot:, local path) to a local jar. */
export async function resolvePlugin(spec: string, mcVersion: string, cacheDir: string): Promise<ResolvedPlugin> {
  const dir = join(cacheDir, "plugins");
  const [kind, ...rest] = spec.split(":");
  const value = rest.join(":");
  if (kind === "private") {
    const base = process.env.HOPPER_PRIVATE_DIR;
    if (!base) throw new Error(`${spec}: private: jars need HOPPER_PRIVATE_DIR, the folder that holds them`);
    if (!/^[A-Za-z0-9._-]+\.jar$/.test(value)) throw new Error(`${spec}: use private:<file name>.jar`);
    const path = join(base, value);
    if (!existsSync(path)) throw new Error(`${spec}: no private jar named ${value} in HOPPER_PRIVATE_DIR`);
    return { spec, pinned: spec, name: value, path };
  }
  if (!/^(modrinth|hangar|url|spigot)$/.test(kind)) {
    if (!existsSync(spec)) throw new Error(`Plugin file not found: ${spec}`);
    return { spec, pinned: spec, name: spec.split("/").pop()!, path: spec };
  }
  if (kind === "url") {
    const name = decodeURIComponent(new URL(value).pathname.split("/").pop() || "plugin.jar");
    const hashName = createHash("sha1").update(value).digest("hex").slice(0, 10);
    const path = join(dir, `url-${hashName}-${name.endsWith(".jar") ? name : name + ".jar"}`);
    await download(value, path);
    return { spec, pinned: spec, name, path };
  }
  if (kind === "spigot") {
    const id = value.split("@")[0];
    const res = await getJson(`https://api.spiget.org/v2/resources/${id}`);
    if (res.premium) throw new Error(`spigot:${id} is a premium resource; download it yourself and use a local path`);
    if (res.external) throw new Error(`spigot:${id} is hosted externally; use url:<direct link> instead`);
    const ver = value.split("@")[1] ?? res.version?.id ?? "latest";
    const path = join(dir, `spigot-${id}-${ver}.jar`);
    const url = value.includes("@") ? `https://api.spiget.org/v2/resources/${id}/versions/${ver}/download` : `https://api.spiget.org/v2/resources/${id}/download`;
    await download(url, path);
    return { spec, pinned: `spigot:${id}@${ver}`, name: `${res.name}.jar`, path };
  }
  const [slugPart, wanted] = value.split("@");
  if (kind === "modrinth") {
    const q = new URLSearchParams({ loaders: JSON.stringify(["paper", "spigot", "bukkit", "folia", "purpur"]) });
    let versions: any[] = await getJson(`https://api.modrinth.com/v2/project/${slugPart}/version?${q}&game_versions=${encodeURIComponent(JSON.stringify([mcVersion]))}`);
    if (!versions.length) versions = await getJson(`https://api.modrinth.com/v2/project/${slugPart}/version?${q}`);
    const v = wanted ? versions.find((x) => x.version_number === wanted) : versions.find((x) => x.version_type === "release") ?? versions[0];
    if (!v) throw new Error(`modrinth:${value}: no matching Bukkit/Paper version`);
    const file = v.files.find((f: any) => f.primary) ?? v.files[0];
    const path = join(dir, `modrinth-${slugPart}-${file.filename}`);
    await download(file.url, path);
    return { spec, pinned: `modrinth:${slugPart}@${v.version_number}`, name: file.filename, path };
  }
  // hangar:[owner/]slug[@version]
  const slug = slugPart.includes("/") ? slugPart.split("/")[1] : slugPart;
  let name = wanted;
  let ver: any;
  if (!name) {
    const list = await getJson(`https://hangar.papermc.io/api/v1/projects/${slug}/versions?limit=10&platform=PAPER&platformVersion=${encodeURIComponent(mcVersion)}`).catch(() => null);
    const any = list?.result?.length ? list : await getJson(`https://hangar.papermc.io/api/v1/projects/${slug}/versions?limit=10&platform=PAPER`);
    ver = any.result.find((r: any) => r.channel?.name === "Release") ?? any.result[0];
    if (!ver) throw new Error(`hangar:${value}: no Paper versions`);
    name = ver.name;
  } else {
    ver = await getJson(`https://hangar.papermc.io/api/v1/projects/${slug}/versions/${name}`);
  }
  const dl = ver.downloads?.PAPER;
  const url = dl?.downloadUrl ?? dl?.externalUrl ?? `https://hangar.papermc.io/api/v1/projects/${slug}/versions/${name}/PAPER/download`;
  const path = join(dir, `hangar-${slug}-${name}.jar`);
  await download(url, path, dl?.fileInfo?.sha256Hash);
  return { spec, pinned: `hangar:${slugPart}@${name}`, name: dl?.fileInfo?.name ?? `${slug}-${name}.jar`, path };
}

const BUILDTOOLS_URL = "https://hub.spigotmc.org/jenkins/job/BuildTools/lastSuccessfulBuild/artifact/target/BuildTools.jar";

/** Spigot can't be downloaded; build it with BuildTools once per version and cache the jar. */
export async function buildSpigot(version: string, cacheDir: string, log: (m: string) => void = (m) => process.stderr.write(`${m}\n`)): Promise<string> {
  const out = join(cacheDir, "spigot", `spigot-${version}.jar`);
  if (existsSync(out)) return out;
  const tools = join(cacheDir, "buildtools");
  mkdirSync(tools, { recursive: true });
  const jar = join(tools, "BuildTools.jar");
  if (!existsSync(jar)) await download(BUILDTOOLS_URL, jar);
  const work = join(tools, `work-${version}`);
  mkdirSync(work, { recursive: true });
  mkdirSync(join(cacheDir, "spigot"), { recursive: true });
  const major = javaForVersion(version);
  const { findJava } = await import("./server.js");
  const java = findJava(major, true);
  const hasGit = spawnSync("git", ["--version"]).status === 0;
  log(`building Spigot ${version} with BuildTools (first time only, takes several minutes)`);
  const args = ["-jar", "../BuildTools.jar", "--rev", version, "--output-dir", "..", "--compile", "spigot"];
  const r =
    java && hasGit
      ? spawnSync(java, args, { cwd: work, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 256 * 1024 * 1024 })
      : spawnSync(
          "docker",
          ["run", "--rm", "-v", `${tools}:/bt`, "-w", `/bt/work-${version}`, `eclipse-temurin:${major}-jdk`, "sh", "-c",
            `(command -v git || (apt-get update -qq && apt-get install -y -qq git >/dev/null)) && java ${args.join(" ")}; s=$?; chown -R ${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0} /bt; exit $s`],
          { stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 256 * 1024 * 1024 },
        );
  const built = join(tools, `spigot-${version}.jar`);
  if (r.status !== 0 || !existsSync(built)) {
    throw new Error(`BuildTools failed for Spigot ${version}:\n${String((r.stdout ?? "") + (r.stderr ?? "")).split("\n").slice(-25).join("\n")}`);
  }
  renameSync(built, out);
  return out;
}
