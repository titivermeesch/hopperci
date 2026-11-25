import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { copyFileSync, createWriteStream, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, cpSync, mkdirSync, type WriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { sleep } from "./util.js";
import { versionJvmFlags } from "./compat.js";
import { clockJvmArgs } from "./clock.js";

export type ServerMode = "local" | "docker" | "sandbox";

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as any).port;
      s.close(() => resolve(port));
    });
  });
}

function javaMajorOf(bin: string): number | null {
  const r = spawnSync(bin, ["-version"], { encoding: "utf8" });
  const out = `${r.stderr ?? ""}${r.stdout ?? ""}`;
  const m = out.match(/version "(\d+)(?:\.(\d+))?/);
  if (!m) return null;
  return m[1] === "1" ? Number(m[2]) : Number(m[1]);
}

/** Find a java binary whose major version is >= `major`, preferring an exact match. */
export function findJava(major: number, exact = false): string | null {
  const candidates: string[] = [];
  for (const k of [`HOPPER_JAVA_${major}`, `JAVA_HOME_${major}`, `JAVA_HOME_${major}_X64`]) {
    const v = process.env[k];
    if (v) candidates.push(v.endsWith("java") ? v : join(v, "bin", "java"));
  }
  for (const root of ["/usr/lib/jvm", "/opt/java", "/Library/Java/JavaVirtualMachines"]) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root)) {
      for (const sub of ["bin/java", "Contents/Home/bin/java"]) {
        const p = join(root, d, sub);
        if (existsSync(p)) candidates.push(p);
      }
    }
  }
  if (process.env.JAVA_HOME) candidates.push(join(process.env.JAVA_HOME, "bin", "java"));
  candidates.push("java");
  let best: { bin: string; v: number } | null = null;
  for (const bin of [...new Set(candidates)]) {
    const v = javaMajorOf(bin);
    if (v === null || v < major) continue;
    if (v === major) return bin;
    if (!exact && (!best || v < best.v)) best = { bin, v };
  }
  return best?.bin ?? null;
}

export function dockerAvailable(): boolean {
  return spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], { encoding: "utf8" }).status === 0;
}

export interface ServerStartOptions {
  serverDir: string; // absolute
  javaMajor: number;
  memory: string;
  mode: ServerMode;
  logFile: string;
  patchCacheDir?: string | null; // where patched Paper libraries are kept between runs
  cacheKey: string; // e.g. paper-1.21.4-232
  version: string;
  /** Run a proxy from proxy.jar on this port instead of a Minecraft server. */
  proxyPort?: number;
}

export interface SandboxLimits {
  cpus?: string;
  memory?: string;
  runtime?: string;
  /** Container the caller runs in, connected to the sandbox network so it can reach the server. */
  attach?: string;
  /** Use this existing internal network instead of creating one (services already joined it). */
  network?: string;
}

/** A running Minecraft server process (local java or docker container). */
export class ServerProcess extends EventEmitter {
  host = "127.0.0.1";
  port = 0;
  harnessPort = 0;
  private proc: ChildProcess | null = null;
  private log: WriteStream | null = null;
  private containerName: string | null = null;
  private network: string | null = null;
  private netName: string | null = null;
  exited = false;
  exitCode: number | null = null;
  doneMs = 0;
  restarts = 0;
  private tail: string[] = [];

  get dir(): string {
    return this.opts.serverDir;
  }

  /** Stop and start again in the same folder, on the same ports where possible. */
  async restart(): Promise<void> {
    await this.stop();
    this.proc = null;
    this.exited = false;
    this.exitCode = null;
    this.doneMs = 0;
    this.restarts++;
    await this.start();
  }

  constructor(private opts: ServerStartOptions & { sandbox?: SandboxLimits }) {
    super();
  }

  async start(): Promise<void> {
    const o = this.opts;
    const sandboxed = o.mode === "sandbox";
    let args: string[];
    if (o.proxyPort) {
      this.port = o.proxyPort;
      this.harnessPort = 0;
      args = ["-Xms128M", "-Xmx512M", "-Dfile.encoding=UTF-8", "-jar", existsSync(join(o.serverDir, "proxy.jar")) ? "proxy.jar" : "velocity.jar"];
    } else {
      this.port = sandboxed ? 25565 : this.restarts && this.port ? this.port : await freePort();
      this.harnessPort = sandboxed ? 25580 : this.restarts && this.harnessPort ? this.harnessPort : await freePort();
      let base = readFileSync(join(o.serverDir, "server.base.properties"), "utf8");
      if (sandboxed) base = base.replace(/^server-ip=.*$/m, "server-ip=");
      writeFileSync(join(o.serverDir, "server.properties"), base + `server-port=${this.port}\n`);
      restorePatchCache(o);
      const jvm = [`-Xms512M`, `-Xmx${o.memory}`, "-Dcom.mojang.eula.agree=true", "-Dpaper.playerconnection.keepalive=120", "-Dfile.encoding=UTF-8"];
      args = [...jvm, ...versionJvmFlags(o.version), ...clockJvmArgs(o.serverDir), "-jar", "server.jar", "nogui"];
    }
    const env = { ...process.env, HOPPER_HARNESS_PORT: String(this.harnessPort) };

    if (o.mode === "local") {
      const java = findJava(o.javaMajor);
      if (!java) throw new Error(`Java ${o.javaMajor}+ not found. Install it, set HOPPER_JAVA_${o.javaMajor}, or use --docker.`);
      this.proc = spawn(java, args, { cwd: o.serverDir, env, stdio: ["pipe", "pipe", "pipe"] });
    } else if (sandboxed) {
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      this.containerName = `hopper-sbx-${id}`;
      if (o.sandbox?.network) {
        this.netName = o.sandbox.network;
      } else {
        this.network = `hopper-sbx-${id}`;
        this.netName = this.network;
        const net = spawnSync("docker", ["network", "create", "--internal", this.network], { encoding: "utf8" });
        if (net.status !== 0) throw new Error(`could not create sandbox network: ${net.stderr}`);
        if (o.sandbox?.attach) spawnSync("docker", ["network", "connect", this.network, o.sandbox.attach]);
      }
      const uid = typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid!()}` : "1000:1000";
      this.proc = spawn(
        "docker",
        [
          "run", "--rm", "-i", "--name", this.containerName, "--network", this.netName!,
          "--user", uid, "--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
          "--cpus", o.sandbox?.cpus ?? "2", "--memory", o.sandbox?.memory ?? "3g", "--pids-limit", "512",
          ...(o.sandbox?.runtime ? ["--runtime", o.sandbox.runtime] : []),
          "-e", `HOPPER_HARNESS_PORT=${this.harnessPort}`, "-e", "HOPPER_HARNESS_HOST=0.0.0.0", "-e", "HOME=/tmp",
          "-v", `${o.serverDir}:/server`, "-w", "/server",
          `eclipse-temurin:${o.javaMajor}-jre`, "java", ...args,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      this.host = await this.containerIp();
    } else {
      this.containerName = `hopper-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const uid = typeof process.getuid === "function" ? `${process.getuid()}:${process.getgid!()}` : undefined;
      this.proc = spawn(
        "docker",
        [
          "run", "--rm", "-i", "--name", this.containerName, "--network", "host",
          ...(uid ? ["--user", uid] : []),
          "-e", `HOPPER_HARNESS_PORT=${this.harnessPort}`, "-e", "HOME=/tmp",
          "-v", `${o.serverDir}:/server`, "-w", "/server",
          `eclipse-temurin:${o.javaMajor}-jre`, "java", ...args,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
    }
    this.log = createWriteStream(o.logFile, { flags: this.restarts ? "a" : "w" });
    const started = Date.now();
    const partial = { out: "", err: "" };
    const onChunk = (stream: "out" | "err") => (chunk: Buffer) => {
      this.log?.write(chunk);
      const parts = (partial[stream] + chunk.toString("utf8")).split(/\r?\n/);
      partial[stream] = parts.pop() ?? "";
      for (const line of parts) {
        if (!line) continue;
        this.tail.push(line);
        if (this.tail.length > 60) this.tail.shift();
        this.emit("line", line);
        if (!this.doneMs && (/Done \(\d/.test(line) || (o.proxyPort && /Listening on \//.test(line)))) {
          this.doneMs = Date.now() - started;
          this.emit("done");
        }
      }
    };
    this.proc.stdout!.on("data", onChunk("out"));
    this.proc.stderr!.on("data", onChunk("err"));
    this.proc.on("exit", (code) => {
      this.exited = true;
      this.exitCode = code;
      this.emit("exit", code);
    });
  }

  private async containerIp(): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const r = spawnSync("docker", ["inspect", "-f", `{{(index .NetworkSettings.Networks "${this.netName}").IPAddress}}`, this.containerName!], { encoding: "utf8" });
      const ip = r.stdout?.trim();
      if (r.status === 0 && ip) return ip;
      if (this.exited) break;
      await sleep(200);
    }
    throw new Error(`sandbox container did not get an address\n${this.lastLines()}`);
  }

  /** Last lines of output, for error messages. */
  lastLines(n = 25): string {
    return this.tail.slice(-n).join("\n");
  }

  async waitDone(timeoutMs = 180_000): Promise<void> {
    if (this.doneMs) return;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`server did not finish starting within ${timeoutMs / 1000}s\n${this.lastLines()}`)), timeoutMs);
      this.once("done", () => {
        clearTimeout(t);
        resolve();
      });
      this.once("exit", (code) => {
        clearTimeout(t);
        reject(new Error(`server exited with code ${code} while starting\n${this.lastLines()}`));
      });
    });
  }

  command(cmd: string) {
    if (!this.exited) this.proc?.stdin?.write(cmd + "\n");
  }

  async stop(timeoutMs = 30_000): Promise<void> {
    if (this.opts.proxyPort && this.proc && !this.exited) {
      this.command("end");
      const deadline = Date.now() + 10_000;
      while (!this.exited && Date.now() < deadline) await sleep(200);
    }
    if (!this.proc || this.exited) {
      this.removeNetwork();
      return this.closeLog();
    }
    this.command("stop");
    const deadline = Date.now() + timeoutMs;
    while (!this.exited && Date.now() < deadline) await sleep(200);
    if (!this.exited) {
      if (this.containerName) spawnSync("docker", ["kill", this.containerName]);
      this.proc.kill("SIGKILL");
      await sleep(300);
    }
    savePatchCache(this.opts);
    this.removeNetwork();
    this.closeLog();
  }

  private removeNetwork() {
    if (!this.network) return;
    if (this.opts.sandbox?.attach) spawnSync("docker", ["network", "disconnect", "-f", this.network, this.opts.sandbox.attach]);
    spawnSync("docker", ["network", "rm", this.network]);
    this.network = null;
  }

  private closeLog() {
    this.log?.end();
    this.log = null;
  }
}

const PATCH_DIRS = ["cache", "libraries", "versions"];

/**
 * Paperclip downloads the vanilla jar and patches it on first start. Do that during prepare (with network) and keep
 * the output in the cache, so execute can run offline.
 */
export async function patchServer(serverDir: string, javaMajor: number, patchCacheDir: string, cacheKey: string): Promise<void> {
  const opts = { serverDir, patchCacheDir, cacheKey } as ServerStartOptions;
  if (existsSync(join(patchCacheDir, cacheKey))) return restorePatchCache(opts);
  // A scratch dir without eula.txt: launchers that ignore patchonly start the server, which then exits at the EULA check.
  const scratch = mkdtempSync(join(tmpdir(), "hopper-patch-"));
  try {
    copyFileSync(join(serverDir, "server.jar"), join(scratch, "server.jar"));
    const java = findJava(javaMajor, true);
    const args = ["-Dpaperclip.patchonly=true", "-jar", "server.jar", "nogui"];
    const run = java
      ? { cmd: java, args }
      : { cmd: "docker", args: ["run", "--rm", ...(process.getuid ? ["--user", `${process.getuid()}:${process.getgid!()}`] : []), "-e", "HOME=/tmp", "-v", `${scratch}:/server`, "-w", "/server", `eclipse-temurin:${javaMajor}-jre`, "java", ...args] };
    const r = spawnSync(run.cmd, run.args, { cwd: scratch, encoding: "utf8", timeout: 300_000, input: "" });
    if (r.error || (r.status !== 0 && !existsSync(join(scratch, "eula.txt")))) {
      throw new Error(`patching the server jar failed:\n${r.error?.message ?? ""}${(r.stdout ?? "") + (r.stderr ?? "")}`.slice(0, 3000));
    }
    savePatchCache({ ...opts, serverDir: scratch });
    restorePatchCache(opts);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function restorePatchCache(o: ServerStartOptions) {
  if (!o.patchCacheDir) return;
  const src = join(o.patchCacheDir, o.cacheKey);
  if (!existsSync(src)) return;
  for (const d of PATCH_DIRS) if (existsSync(join(src, d))) cpSync(join(src, d), join(o.serverDir, d), { recursive: true });
}

function savePatchCache(o: ServerStartOptions) {
  if (!o.patchCacheDir) return;
  const dest = join(o.patchCacheDir, o.cacheKey);
  if (existsSync(dest)) return;
  try {
    mkdirSync(dest, { recursive: true });
    for (const d of PATCH_DIRS) if (existsSync(join(o.serverDir, d))) cpSync(join(o.serverDir, d), join(dest, d), { recursive: true });
  } catch {
    // cache is best effort
  }
}
