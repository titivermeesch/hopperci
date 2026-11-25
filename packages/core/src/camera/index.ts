import { spawnSync } from "node:child_process";
import { join } from "node:path";
import type { HarnessClient } from "../harness-client.js";
import { sleep } from "../util.js";
import { cameraAccount } from "./auth.js";
import { readInstall } from "./client.js";
import { CameraProcess } from "./process.js";

export { cameraLogin, cameraAccount, hasCameraLogin, cameraAuthDir } from "./auth.js";
export { installClient } from "./client.js";

let hinted = false;
const hint = (why: string) => {
  if (hinted) return;
  hinted = true;
  process.stderr.write(`screenshots use the built-in renderer (${why}). For in-game screenshots and video, run "hopper camera login".\n`);
};

const has = (bin: string) => spawnSync("sh", ["-c", `command -v ${bin}`]).status === 0;

export interface CameraBackend {
  name: string;
  client: HarnessClient;
}

/** The real client watching a test: follows a player in first person, takes screenshots, records video. */
export class CameraController {
  following: string | null = null;
  videoStartedAt = 0;
  private followingOn: CameraBackend | null = null;

  constructor(
    public name: string,
    private proc: CameraProcess,
    private backends: CameraBackend[],
    private proxyCommand: ((cmd: string) => void) | null,
  ) {}

  private async locate(player: string): Promise<CameraBackend | null> {
    for (const b of this.backends) {
      const p = await b.client.call<any>("player", { name: player }).catch(() => null);
      if (p?.online) return b;
    }
    return null;
  }

  async waitJoined(timeoutMs: number): Promise<CameraBackend> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.proc.exited) throw new Error(`camera client exited\n${this.proc.lastLines()}`);
      const b = await this.locate(this.name);
      if (b) return b;
      await sleep(1000);
    }
    throw new Error(`camera client did not join within ${timeoutMs / 1000}s\n${this.proc.lastLines()}`);
  }

  async follow(target: string): Promise<boolean> {
    try {
      const t = await this.locate(target);
      if (!t) return false;
      let c = await this.locate(this.name);
      if (c?.name !== t.name) {
        if (!this.proxyCommand) return false;
        this.proxyCommand(`send ${this.name} ${t.name}`);
        const deadline = Date.now() + 15_000;
        while ((c = await this.locate(this.name))?.name !== t.name && Date.now() < deadline) await sleep(300);
        if (c?.name !== t.name) return false;
        await t.client.call("camera", { player: this.name, action: "hide" });
      }
      await t.client.call("camera", { player: this.name, action: "spectate", target });
      this.following = target;
      this.followingOn = t;
      await sleep(800);
      return true;
    } catch {
      return false;
    }
  }

  /** Show a chat line the followed player got on the camera's screen; a spectator doesn't get the player's chat. */
  relay(player: string, json: unknown, text: string) {
    if (player !== this.following || !this.followingOn) return;
    const args: Record<string, unknown> = { player: this.name, action: "say", text };
    if (json && typeof json === "object") args.json = JSON.stringify(json);
    this.followingOn.client.call("camera", args).catch(() => {});
  }

  capture(file: string) {
    return this.proc.capture(file);
  }

  startVideo(file: string) {
    this.videoStartedAt = Date.now();
    this.proc.startVideo(file);
  }

  stopVideo() {
    return this.proc.stopVideo();
  }

  async stop() {
    await this.proc.stop();
  }
}

export interface StartCameraOptions {
  version: string | undefined; // client version installed at prepare time, or undefined
  cacheDir: string;
  workDir: string;
  connect: { host: string; port: number };
  backends: CameraBackend[];
  proxyCommand: ((cmd: string) => void) | null;
  log: (line: string) => void;
}

/** Start the camera, or return null (and say why once) so screenshots fall back to the built-in renderer. */
export async function startCamera(o: StartCameraOptions): Promise<CameraController | null> {
  if (!o.version) return hint("no camera login when the run was prepared"), null;
  if (!has("Xvfb")) return hint("Xvfb is not installed"), null;
  if (!has("ffmpeg")) return hint("ffmpeg is not installed"), null;
  const install = readInstall(o.version, o.cacheDir);
  if (!install) return hint(`Minecraft ${o.version} client is not in the cache`), null;
  const account = await cameraAccount();
  if (!account) return hint("no camera login"), null;
  const proc = new CameraProcess({
    install,
    cacheDir: o.cacheDir,
    gameDir: join(o.workDir, "game"),
    account,
    host: o.connect.host,
    port: o.connect.port,
    logFile: join(o.workDir, "client.log"),
  });
  try {
    for (const b of o.backends) await b.client.call("camera", { player: account.name, action: "expect" }).catch(() => {});
    await proc.start();
    const cam = new CameraController(account.name, proc, o.backends, o.proxyCommand);
    const b = await cam.waitJoined(180_000);
    await b.client.call("camera", { player: account.name, action: "hide" });
    await sleep(6000);
    o.log(`camera ${account.name} joined`);
    return cam;
  } catch (e) {
    await proc.stop().catch(() => {});
    process.stderr.write(`camera unavailable: ${(e as Error).message.split("\n")[0]}\n`);
    return null;
  }
}
