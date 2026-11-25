import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { freePort } from "./server.js";
import { sleep } from "./util.js";

const require = createRequire(import.meta.url);
// The viewer only draws y 0-255; Hopper's flat world keeps its surface at y=4 on every version for this.

let browserPromise: Promise<any> | null = null;
let unavailable: string | null = null;
let warned = false;

/** A Chromium that can render WebGL headless: HOPPER_CHROMIUM, Playwright's, or a system one. */
function findChromium(): string | null {
  const env = process.env.HOPPER_CHROMIUM;
  if (env && existsSync(env)) return env;
  try {
    const p = require("playwright-core").chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch {
    // no bundled path
  }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH ?? join(homedir(), ".cache", "ms-playwright");
  if (existsSync(root)) {
    const dirs = readdirSync(root)
      .filter((d) => /^chromium(_headless_shell)?-\d+$/.test(d))
      .sort((a, b) => Number(b.split("-").pop()) - Number(a.split("-").pop()));
    for (const d of dirs) {
      for (const sub of ["chrome-linux64/chrome", "chrome-headless-shell-linux64/chrome-headless-shell", "chrome-linux/chrome"]) {
        const p = join(root, d, sub);
        if (existsSync(p)) return p;
      }
    }
  }
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) if (existsSync(p)) return p;
  return null;
}

async function browser() {
  if (unavailable) return null;
  if (!browserPromise) {
    const exe = findChromium();
    if (!exe) {
      unavailable = "no Chromium found (set HOPPER_CHROMIUM)";
      process.stderr.write(`screenshots disabled: ${unavailable}\n`);
      return null;
    }
    browserPromise = require("playwright-core")
      .chromium.launch({ executablePath: exe, headless: true, args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] })
      .catch((e: Error) => {
        unavailable = e.message.split("\n")[0];
        process.stderr.write(`screenshots disabled: ${unavailable}\n`);
        return null;
      });
  }
  return browserPromise;
}

export async function closeBrowser() {
  const b = await browserPromise?.catch(() => null);
  browserPromise = null;
  await b?.close().catch(() => {});
}

/** Returns false when screenshots are unavailable. */
export async function captureView(bot: any, file: string): Promise<boolean> {
  const b = await browser();
  if (!b || !bot?.entity) return false;
  let server: { close: () => void; port: number };
  try {
    server = await startViewer(bot);
  } catch (e) {
    unavailable = `viewer failed to start: ${(e as Error).message.split("\n")[0]}`;
    process.stderr.write(`screenshots disabled: ${unavailable}\n`);
    return false;
  }
  const port = server.port;
  const page = await b.newPage({ viewport: { width: 960, height: 540 } });
  if (process.env.HOPPER_TRACE) page.on("console", (m: any) => process.stderr.write(`[viewer] ${m.type()} ${m.text()}\n`));
  if (process.env.HOPPER_TRACE) page.on("response", (r: any) => r.status() >= 400 && process.stderr.write(`[viewer] ${r.status()} ${r.url()}\n`));
  if (process.env.HOPPER_TRACE) page.on("pageerror", (e: any) => process.stderr.write(`[viewer] error ${e.message}\n`));
  try {
    await page.goto(`http://127.0.0.1:${port}`, { waitUntil: "load", timeout: 15_000 });
    await sleep(500);
    bot.emit("move");
    await page.waitForFunction(() => !!document.querySelector("canvas"), null, { timeout: 10_000 });
    // Take frames until the world shows up (less than 90% sky), at most HOPPER_SHOT_WAIT_MS.
    const maxWait = Number(process.env.HOPPER_SHOT_WAIT_MS ?? 8000);
    const start = Date.now();
    let shot: Buffer;
    for (;;) {
      bot.emit("move");
      await sleep(400);
      shot = await page.screenshot();
      if (Date.now() - start > maxWait || (await skyFraction(page, shot)) < 0.9) break;
    }
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, shot);
    return true;
  } catch (e) {
    if (!warned) {
      warned = true;
      process.stderr.write(`screenshot failed: ${(e as Error).message.split("\n")[0]}\n`);
    }
    return false;
  } finally {
    await page.close().catch(() => {});
    server.close();
  }
}

/** Share of pixels with the viewer's sky color, measured in the page on a downscaled copy of the frame. */
async function skyFraction(page: any, png: Buffer): Promise<number> {
  return page.evaluate(async (b64: string) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0, 64, 36);
    const d = g.getImageData(0, 0, 64, 36).data;
    let sky = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 150 && d[i + 1] > 195 && d[i + 2] > 205) sky++;
    return sky / (d.length / 4);
  }, png.toString("base64"));
}

export function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

export function relativeShot(runDir: string, file: string) {
  return relative(runDir, file);
}

/** The prismarine-viewer web server for one bot, first person (its lib/mineflayer.js without the canvas import). */
async function startViewer(bot: any): Promise<{ close: () => void; port: number }> {
  const express = require("express");
  const { WorldView } = require("prismarine-viewer/viewer/lib/worldView");
  const { setupRoutes } = require("prismarine-viewer/lib/common");
  const app = express();
  const http = require("http").createServer(app);
  const io = require("socket.io")(http, { path: "/socket.io" });
  setupRoutes(app, "");
  const cleanups: (() => void)[] = [];
  io.on("connection", (socket: any) => {
    socket.emit("version", bot.version);
    const worldView = new WorldView(bot.world, 4, bot.entity.position, socket);
    worldView.init(bot.entity.position);
    const pos = () => {
      socket.emit("position", { pos: bot.entity.position, yaw: bot.entity.yaw, pitch: Math.min(bot.entity.pitch, -0.35), addMesh: true });
      worldView.updatePosition(bot.entity.position);
    };
    bot.on("move", pos);
    worldView.listenToBot(bot);
    pos();
    let done = false;
    const off = () => {
      if (done) return;
      done = true;
      bot.removeListener("move", pos);
      try {
        worldView.removeListenersFromBot(bot);
      } catch {
        // already removed
      }
    };
    cleanups.push(off);
    socket.on("disconnect", off);
  });
  const port = await freePort();
  await new Promise<void>((r) => http.listen(port, "127.0.0.1", r));
  return {
    port,
    close: () => {
      for (const c of cleanups) c();
      io.close();
      http.close();
    },
  };
}
