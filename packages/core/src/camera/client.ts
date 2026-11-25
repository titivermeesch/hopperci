import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import AdmZip from "adm-zip";

const MANIFEST = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const RESOURCES = "https://resources.download.minecraft.net";

export interface ClientInstall {
  id: string;
  javaMajor: number;
  mainClass: string;
  classpath: string[]; // relative to cacheDir
  nativesDir: string; // relative to cacheDir
  assetsDir: string; // relative to cacheDir
  assetIndex: string;
  gameArgs: (string | { rules: Rule[]; value: string | string[] })[];
  jvmArgs: (string | { rules: Rule[]; value: string | string[] })[];
  legacy: boolean;
}

interface Rule {
  action: "allow" | "disallow";
  os?: { name?: string; arch?: string };
  features?: Record<string, boolean>;
}

async function json(url: string): Promise<any> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`GET ${url} -> HTTP ${r.status}`);
  return r.json();
}

async function fetchTo(url: string, dest: string, sha1?: string) {
  if (existsSync(dest) && (!sha1 || createHash("sha1").update(readFileSync(dest)).digest("hex") === sha1)) return;
  mkdirSync(dirname(dest), { recursive: true });
  for (let attempt = 0; ; attempt++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`GET ${url} -> HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (sha1 && createHash("sha1").update(buf).digest("hex") !== sha1) throw new Error(`checksum mismatch for ${url}`);
      writeFileSync(`${dest}.part`, buf);
      renameSync(`${dest}.part`, dest);
      return;
    } catch (e) {
      if (attempt >= 3) throw e;
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
    }
  }
}

async function pool<T>(items: T[], n: number, fn: (t: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export function rulesAllow(rules: Rule[] | undefined, features: Record<string, boolean> = {}): boolean {
  if (!rules?.length) return true;
  let allowed = false;
  for (const r of rules) {
    const osOk = !r.os || ((!r.os.name || r.os.name === "linux") && (!r.os.arch || r.os.arch === "x86_64" || r.os.arch === "x64"));
    const featOk = !r.features || Object.entries(r.features).every(([k, v]) => !!features[k] === v);
    if (osOk && featOk) allowed = r.action === "allow";
  }
  return allowed;
}

/** Newest release whose id equals or starts with `version` (26.3 -> 26.3, 1.21 -> 1.21). */
export async function resolveClientVersion(version: string): Promise<{ id: string; url: string } | null> {
  const m = await json(MANIFEST);
  const exact = m.versions.find((v: any) => v.id === version);
  return exact ? { id: exact.id, url: exact.url } : null;
}

/** Download the client, libraries, natives and assets into `cacheDir/camera`. Needs network; idempotent. */
export async function installClient(version: string, cacheDir: string, log: (m: string) => void = () => {}): Promise<ClientInstall> {
  const root = join(cacheDir, "camera");
  const installFile = join(root, "versions", version, "install.json");
  if (existsSync(installFile)) return JSON.parse(readFileSync(installFile, "utf8"));
  const v = await resolveClientVersion(version);
  if (!v) throw new Error(`Minecraft ${version} has no client release`);
  const j = await json(v.url);
  log(`camera: downloading Minecraft ${j.id} client`);

  const vdir = join(root, "versions", j.id);
  const clientJar = join(vdir, `${j.id}.jar`);
  await fetchTo(j.downloads.client.url, clientJar, j.downloads.client.sha1);

  const classpath: string[] = [];
  const natives: { file: string; exclude: string[] }[] = [];
  const libs: { url: string; dest: string; sha1?: string }[] = [];
  for (const lib of j.libraries) {
    if (!rulesAllow(lib.rules)) continue;
    const art = lib.downloads?.artifact;
    if (art) {
      const dest = join(root, "libraries", art.path);
      libs.push({ url: art.url, dest, sha1: art.sha1 });
      if (!lib.natives) classpath.push(dest);
    }
    const classifier = lib.natives?.linux?.replace("${arch}", "64");
    const nat = classifier && lib.downloads?.classifiers?.[classifier];
    if (nat) {
      const dest = join(root, "libraries", nat.path);
      libs.push({ url: nat.url, dest, sha1: nat.sha1 });
      natives.push({ file: dest, exclude: lib.extract?.exclude ?? ["META-INF/"] });
    }
    if (art && /natives-linux/.test(art.path) && !lib.natives) natives.push({ file: dest(art.path, root), exclude: ["META-INF/"] });
  }
  await pool(libs, 8, (l) => fetchTo(l.url, l.dest, l.sha1));
  classpath.push(clientJar);

  const nativesDir = join(vdir, "natives");
  mkdirSync(nativesDir, { recursive: true });
  for (const n of natives) {
    const zip = new AdmZip(n.file);
    for (const e of zip.getEntries()) {
      if (e.isDirectory || n.exclude.some((x) => e.entryName.startsWith(x))) continue;
      if (!/\.(so|so\.\d+)$/.test(e.entryName)) continue;
      writeFileSync(join(nativesDir, e.entryName.split("/").pop()!), e.getData());
    }
  }

  const assetsDir = join(root, "assets");
  const idxFile = join(assetsDir, "indexes", `${j.assetIndex.id}.json`);
  await fetchTo(j.assetIndex.url, idxFile, j.assetIndex.sha1);
  const idx = JSON.parse(readFileSync(idxFile, "utf8"));
  const objects = Object.entries(idx.objects as Record<string, { hash: string }>)
    .filter(([name]) => !/\.ogg$/.test(name))
    .map(([, o]) => o.hash);
  log(`camera: ${objects.length} asset files (sounds skipped)`);
  await pool([...new Set(objects)], 16, (h) => fetchTo(`${RESOURCES}/${h.slice(0, 2)}/${h}`, join(assetsDir, "objects", h.slice(0, 2), h), h));

  const legacy = !j.arguments;
  const install: ClientInstall = {
    id: j.id,
    javaMajor: j.javaVersion?.majorVersion ?? 8,
    mainClass: j.mainClass,
    classpath: classpath.map((p) => relative(cacheDir, p)),
    nativesDir: relative(cacheDir, nativesDir),
    assetsDir: relative(cacheDir, assetsDir),
    assetIndex: j.assetIndex.id,
    gameArgs: legacy ? String(j.minecraftArguments).split(" ") : j.arguments.game,
    jvmArgs: legacy ? ["-Djava.library.path=${natives_directory}", "-cp", "${classpath}"] : j.arguments.jvm,
    legacy,
  };
  mkdirSync(dirname(installFile), { recursive: true });
  writeFileSync(installFile, JSON.stringify(install, null, 2));
  return install;
}

function dest(path: string, root: string) {
  return join(root, "libraries", path);
}

export function readInstall(version: string, cacheDir: string): ClientInstall | null {
  const f = join(cacheDir, "camera", "versions", version, "install.json");
  return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null;
}

export function expandArgs(list: ClientInstall["gameArgs"], vars: Record<string, string>, features: Record<string, boolean>): string[] {
  const out: string[] = [];
  for (const a of list) {
    const values = typeof a === "string" ? [a] : rulesAllow(a.rules, features) ? [a.value].flat() : [];
    for (const v of values) out.push(v.replace(/\$\{(\w+)\}/g, (_, k) => vars[k] ?? ""));
  }
  return out;
}
