import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, createWriteStream, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findJava } from "../server.js";
import { sleep } from "../util.js";
import { expandArgs, type ClientInstall } from "./client.js";

export interface CameraAccount {
  name: string;
  uuid: string;
  token: string;
  xuid?: string;
}

export interface CameraStart {
  install: ClientInstall;
  cacheDir: string;
  gameDir: string;
  account: CameraAccount;
  host: string;
  port: number;
  width?: number;
  height?: number;
  logFile: string;
  /** Verification only: start the client's own demo mode instead of joining a server. */
  demo?: boolean;
}

const OPTIONS = (renderDistance: number, guiScale: number) =>
  [
    "version:0",
    "onboardAccessibility:false",
    "skipMultiplayerWarning:true",
    "joinedFirstServer:true",
    "tutorialStep:none",
    "narrator:0",
    "pauseOnLostFocus:false",
    `renderDistance:${renderDistance}`,
    `simulationDistance:5`,
    "graphicsMode:0",
    "fancyGraphics:false",
    "renderClouds:\"false\"",
    "particles:2",
    "entityShadows:false",
    "lang:en_us",
    "soundCategory_master:0.0",
    "soundCategory_music:0.0",
    "chatVisibility:0",
    "fov:0.0",
    `guiScale:${guiScale}`,
    "maxFps:30",
    "enableVsync:false",
    "fullscreen:false",
    // old clients (1.8 to 1.16) spin forever on "Unable to access address of buffer" with native epoll on a new JDK
    "useNativeTransport:false",
    "realmsNotifications:false",
    "showSubtitles:false",
    "hideServerAddress:true",
    "allowServerListing:false",
    "telemetryOptInExtra:false",
    "onboardingAccessibility:false",
  ].join("\n") + "\n";

const LOG_LIMIT = 20_000_000;

function freeDisplay(): number {
  for (let n = 99; n < 200; n++) if (!existsSync(`/tmp/.X11-unix/X${n}`) && !existsSync(`/tmp/.X${n}-lock`)) return n;
  throw new Error("no free X display number");
}

/** The real Minecraft client on a virtual display, plus ffmpeg capture of that display. */
export class CameraProcess {
  display = 0;
  width: number;
  height: number;
  private xvfb: ChildProcess | null = null;
  private java: ChildProcess | null = null;
  private recorder: ChildProcess | null = null;
  exited = false;
  private tail: string[] = [];

  constructor(private o: CameraStart) {
    // HOPPER_CAMERA_SIZE=1920x1080 for sharper pictures and videos; the default keeps runs light.
    const size = /^(\d{3,4})x(\d{3,4})$/.exec(process.env.HOPPER_CAMERA_SIZE ?? "");
    this.width = o.width ?? (size ? Number(size[1]) : 1280);
    this.height = o.height ?? (size ? Number(size[2]) : 720);
  }

  lastLines(n = 20) {
    return this.tail.slice(-n).join("\n");
  }

  async start() {
    const o = this.o;
    const java = findJava(o.install.javaMajor, true) ?? findJava(o.install.javaMajor);
    if (!java) throw new Error(`camera needs Java ${o.install.javaMajor}`);
    this.display = freeDisplay();
    this.xvfb = spawn("Xvfb", [`:${this.display}`, "-screen", "0", `${this.width}x${this.height}x24`, "-nolisten", "tcp", "-nocursor"], { stdio: "ignore" });
    for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${this.display}`); i++) await sleep(100);
    if (!existsSync(`/tmp/.X11-unix/X${this.display}`)) throw new Error("Xvfb did not start");

    mkdirSync(o.gameDir, { recursive: true });
    writeFileSync(join(o.gameDir, "options.txt"), OPTIONS(6, Math.max(2, Math.floor(this.height / 320))));
    const abs = (p: string) => join(o.cacheDir, p);
    const natives = join(o.gameDir, "natives");
    rmSync(natives, { recursive: true, force: true });
    cpSync(abs(o.install.nativesDir), natives, { recursive: true });
    const modern = !o.install.legacy;
    const supportsQuickPlay = o.install.gameArgs.some((a) => typeof a !== "string" && JSON.stringify(a).includes("quickPlayMultiplayer"));
    const vars: Record<string, string> = {
      auth_player_name: o.account.name,
      version_name: o.install.id,
      game_directory: o.gameDir,
      assets_root: abs(o.install.assetsDir),
      game_assets: abs(o.install.assetsDir),
      assets_index_name: o.install.assetIndex,
      auth_uuid: o.account.uuid.replace(/-/g, ""),
      auth_access_token: o.account.token,
      auth_session: o.account.token,
      clientid: "",
      auth_xuid: o.account.xuid ?? "",
      user_type: "msa",
      version_type: "release",
      user_properties: "{}",
      resolution_width: String(this.width),
      resolution_height: String(this.height),
      quickPlayMultiplayer: `${o.host}:${o.port}`,
      natives_directory: natives,
      launcher_name: "hopper",
      launcher_version: "1",
      classpath: o.install.classpath.map(abs).join(":"),
    };
    const features = { has_custom_resolution: true, is_quick_play_multiplayer: !o.demo && supportsQuickPlay, is_demo_user: !!o.demo };
    const jvm = ["-Xmx1G", "-Xms256M", "-Dio.netty.transport.noNative=true", ...expandArgs(o.install.jvmArgs, vars, features)];
    const game = expandArgs(o.install.gameArgs, vars, features);
    if (!modern) game.push("--width", String(this.width), "--height", String(this.height));
    if (!o.demo && !supportsQuickPlay) game.push("--server", o.host, "--port", String(o.port));
    if (o.demo && !modern) game.push("--demo");

    const log = createWriteStream(o.logFile);
    const redact = (text: string) => (o.account.token.length > 8 ? text.split(o.account.token).join("***") : text);
    // a client stuck in an error loop can write gigabytes; the first part is the useful one
    let logged = 0;
    this.java = spawn(java, [...jvm, o.install.mainClass, ...game], {
      cwd: o.gameDir,
      env: { ...process.env, DISPLAY: `:${this.display}`, LIBGL_ALWAYS_SOFTWARE: "1", MESA_GL_VERSION_OVERRIDE: "4.5", MESA_GLSL_VERSION_OVERRIDE: "450", __GL_SYNC_TO_VBLANK: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const onData = (d: Buffer) => {
      const text = redact(d.toString());
      if (logged < LOG_LIMIT) {
        log.write(text);
        logged += text.length;
        if (logged >= LOG_LIMIT) log.write(`\n[hopper] client.log stopped at ${LOG_LIMIT / 1e6} MB\n`);
      }
      for (const l of text.split("\n")) if (l.trim()) {
        this.tail.push(l);
        if (this.tail.length > 80) this.tail.shift();
      }
    };
    this.java.stdout!.on("data", onData);
    this.java.stderr!.on("data", onData);
    this.java.on("exit", () => {
      this.exited = true;
      log.end();
    });
  }

  async capture(file: string): Promise<boolean> {
    mkdirSync(join(file, ".."), { recursive: true });
    const r = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "x11grab", "-video_size", `${this.width}x${this.height}`, "-i", `:${this.display}`, "-frames:v", "1", file], { timeout: 15_000 });
    return r.status === 0 && existsSync(file);
  }

  startVideo(file: string) {
    this.stopVideo();
    mkdirSync(join(file, ".."), { recursive: true });
    // HOPPER_CAMERA_FPS=30 and HOPPER_CAMERA_CRF=18 record a video good enough to show; the defaults keep files small.
    const fps = String(Number(process.env.HOPPER_CAMERA_FPS) || 15);
    const crf = String(Number(process.env.HOPPER_CAMERA_CRF) || 30);
    this.recorder = spawn(
      "ffmpeg",
      ["-loglevel", "error", "-y", "-f", "x11grab", "-framerate", fps, "-video_size", `${this.width}x${this.height}`, "-i", `:${this.display}`,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", crf, "-pix_fmt", "yuv420p", "-movflags", "+faststart", file],
      { stdio: ["pipe", "ignore", "ignore"] },
    );
  }

  async stopVideo(): Promise<void> {
    const r = this.recorder;
    this.recorder = null;
    if (!r || r.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        r.kill("SIGKILL");
        resolve();
      }, 10_000);
      r.on("exit", () => {
        clearTimeout(t);
        resolve();
      });
      r.stdin?.write("q");
      r.stdin?.end();
    });
  }

  async stop() {
    await this.stopVideo();
    this.java?.kill("SIGTERM");
    await sleep(500);
    if (this.java && this.java.exitCode === null) this.java.kill("SIGKILL");
    this.xvfb?.kill("SIGTERM");
  }
}
