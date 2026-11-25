// Child process that hosts a share of the bots in a load test. Spreading bots over processes keeps one
// event loop from falling behind on keepalives.
import mineflayer from "mineflayer";
import { applyBotPatches } from "./bot-patches.js";
import { parseBrainSpec, startBrain } from "./brains.js";
import { componentText } from "./bot.js";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export interface HostStart {
  type: "start";
  host: string;
  port: number;
  version: string;
  bots: { name: string; delayMs: number }[];
  commands: string[];
  loop: string[];
  loopEveryMs: number;
  brain: unknown;
  testsDir: string;
}

type Out =
  | { type: "joined"; name: string }
  | { type: "failed"; name: string; error: string }
  | { type: "kicked"; name: string; reason: string }
  | { type: "left"; name: string }
  | { type: "log"; text: string };

const send = (m: Out) => process.send?.(m);
const live: { bot: any; stop: () => void; timer?: NodeJS.Timeout }[] = [];
let stopping = false;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runBot(cfg: HostStart, name: string, delayMs: number) {
  await sleep(delayMs);
  if (stopping) return;
  const bot: any = mineflayer.createBot({ host: cfg.host, port: cfg.port, username: name, version: cfg.version, auth: "offline", hideErrors: true, checkTimeoutInterval: 120_000 } as any);
  applyBotPatches(bot);
  const ChatMessage = require("prismarine-chat")(bot.registry ?? cfg.version);
  const entry: { bot: any; stop: () => void; timer?: NodeJS.Timeout } = { bot, stop: () => {} };
  let joined = false;
  bot.on("kicked", (r: unknown) => send({ type: "kicked", name, reason: componentText(ChatMessage, r).slice(0, 200) }));
  bot.on("end", () => joined && !stopping && send({ type: "left", name }));
  bot.on("error", () => {});
  try {
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no spawn within 30s")), 30_000);
      bot.once("spawn", () => {
        clearTimeout(t);
        resolve();
      });
      bot.once("kicked", (r: unknown) => {
        clearTimeout(t);
        reject(new Error(`kicked: ${componentText(ChatMessage, r)}`));
      });
      bot.once("end", () => {
        clearTimeout(t);
        reject(new Error("disconnected while joining"));
      });
    });
  } catch (e) {
    send({ type: "failed", name, error: (e as Error).message });
    bot.quit?.();
    return;
  }
  joined = true;
  live.push(entry);
  send({ type: "joined", name });
  for (const c of cfg.commands) {
    bot.chat(c);
    await sleep(300);
  }
  const spec = parseBrainSpec(cfg.brain);
  if (spec) {
    try {
      entry.stop = await startBrain(bot, spec, cfg.testsDir, () => {});
    } catch (e) {
      send({ type: "log", text: `${name}: brain failed: ${(e as Error).message}` });
    }
  }
  if (cfg.loop.length) {
    let i = 0;
    const tick = () => {
      if (stopping) return;
      bot.chat(cfg.loop[i++ % cfg.loop.length]);
      entry.timer = setTimeout(tick, cfg.loopEveryMs * (0.75 + Math.random() * 0.5));
    };
    entry.timer = setTimeout(tick, Math.random() * cfg.loopEveryMs);
  }
}

process.on("message", async (msg: any) => {
  if (msg?.type === "start") {
    const cfg = msg as HostStart;
    await Promise.all(cfg.bots.map((b) => runBot(cfg, b.name, b.delayMs)));
  } else if (msg?.type === "stop") {
    stopping = true;
    for (const e of live) {
      if (e.timer) clearTimeout(e.timer);
      try {
        e.stop();
      } catch {
        // a bot that already disconnected must not stop the others from shutting down
      }
      e.bot.quit?.();
    }
    await sleep(1000);
    process.exit(0);
  }
});
