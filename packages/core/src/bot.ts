import { createRequire } from "node:module";
import mineflayer from "mineflayer";
import type { TimelineEntry } from "./results.js";
import { applyBotPatches } from "./bot-patches.js";
import { attachHud } from "./hud.js";
import { startBrain, type BrainSpec } from "./brains.js";
import { itemKey, sleep, stripColors, type Vec3Like } from "./util.js";

const require = createRequire(import.meta.url);
const { Vec3 } = require("vec3");
const pathfinderPkg = require("mineflayer-pathfinder");

type DistributiveOmit<T, K extends keyof any> = T extends any ? Omit<T, K> : never;

export interface Recorder {
  record(entry: DistributiveOmit<TimelineEntry, "t" | "tick"> & { tick?: number | null }): void;
  relayChat?(player: string, json: unknown, text: string): void;
}

export interface ChatLine {
  text: string;
  position: "chat" | "system" | "actionbar";
  at: number;
}

export interface WindowSnapshot {
  title: string;
  type: string;
  items: { slot: number; type: string; amount: number; name: string | null }[];
}

export function componentText(ChatMessage: any, v: unknown): string {
  if (v === null || v === undefined) return "";
  try {
    let value: any = v;
    if (typeof value === "string") {
      try {
        value = JSON.parse(value);
      } catch {
        return stripColors(value);
      }
    }
    if (typeof value === "string") return stripColors(value);
    if (typeof value === "object" && value.type && "value" in value) return stripColors(ChatMessage.fromNotch(value).toString());
    return stripColors(new ChatMessage(value).toString());
  } catch {
    return stripColors(String(v));
  }
}

/**
 * A test player: a Mineflayer bot plus everything it has seen, so expectations can look back in time
 * ("did alice receive a message containing X since the step started").
 */
export class Player {
  bot: any;
  chat: ChatLine[] = [];
  titles: { text: string; type: "title" | "subtitle"; at: number }[] = [];
  kicked: { reason: string; at: number } | null = null;
  window: WindowSnapshot | null = null;
  windowHistory: { snapshot: WindowSnapshot | null; at: number }[] = [];
  private ChatMessage: any;
  connected = false;

  constructor(
    public name: string,
    private host: string,
    private port: number,
    private version: string,
    private recorder: Recorder,
  ) {}

  async join(timeoutMs = 30_000): Promise<void> {
    this.kicked = null;
    const bot: any = mineflayer.createBot({
      host: this.host,
      port: this.port,
      username: this.name,
      version: this.version,
      auth: "offline",
      hideErrors: true,
      checkTimeoutInterval: 120_000,
      physicsEnabled: true,
    } as any);
    this.bot = bot;
    applyBotPatches(bot);
    this.ChatMessage = require("prismarine-chat")(bot.registry ?? this.version);
    (this as any).hud = attachHud(bot, this.ChatMessage);
    bot.loadPlugin(pathfinderPkg.pathfinder);

    bot.on("messagestr", (_m: string, position: string, json: any) => {
      const text = componentText(this.ChatMessage, json?.json ?? json) || stripColors(_m);
      const pos = position === "game_info" ? "actionbar" : position === "chat" ? "chat" : "system";
      this.chat.push({ text, position: pos, at: Date.now() });
      this.recorder.record({ kind: "chat", player: this.name, text, position: pos });
      // Join and leave lines reach the camera itself; everything else only this bot sees.
      if (pos !== "actionbar" && !/ (joined|left) the game$/.test(text)) this.recorder.relayChat?.(this.name, json?.json ?? json, text);
    });
    bot.on("title", (text: unknown, type: "title" | "subtitle") => {
      const t = componentText(this.ChatMessage, text);
      this.titles.push({ text: t, type, at: Date.now() });
      this.recorder.record({ kind: "title", player: this.name, text: t, type });
    });
    bot.on("windowOpen", (w: any) => {
      this.window = this.snapshot(w);
      this.windowHistory.push({ snapshot: this.window, at: Date.now() });
      this.recorder.record({ kind: "window", player: this.name, action: "open", title: this.window.title, items: this.window.items });
    });
    bot.on("windowClose", () => {
      this.window = null;
      this.windowHistory.push({ snapshot: null, at: Date.now() });
      this.recorder.record({ kind: "window", player: this.name, action: "close" });
    });
    bot.on("kicked", (reason: unknown) => {
      const r = componentText(this.ChatMessage, reason);
      this.kicked = { reason: r, at: Date.now() };
      this.recorder.record({ kind: "kick", player: this.name, reason: r });
    });
    bot.on("end", () => {
      this.connected = false;
    });

    await new Promise<void>((resolve, reject) => {
      const fail = (e: Error) => {
        clearTimeout(t);
        try {
          bot.end();
        } catch {
          // already closed
        }
        reject(e);
      };
      const t = setTimeout(() => fail(new Error(`${this.name} could not join within ${timeoutMs / 1000}s`)), timeoutMs);
      bot.once("spawn", () => {
        clearTimeout(t);
        resolve();
      });
      bot.once("kicked", (r: unknown) => fail(new Error(`${this.name} was kicked while joining: ${componentText(this.ChatMessage, r)}`)));
      bot.once("error", (e: Error) => fail(new Error(`${this.name} failed to join: ${e.message}`)));
    });
    this.connected = true;
    const movements = new pathfinderPkg.Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    bot.pathfinder.setMovements(movements);
    // Let chunks and the initial inventory arrive.
    await sleep(250);
  }

  /** Live window contents (updated as the server changes slots). */
  currentWindow(): WindowSnapshot | null {
    const w = this.bot?.currentWindow;
    if (!w) return null;
    this.window = this.snapshot(w);
    return this.window;
  }

  private snapshot(w: any): WindowSnapshot {
    const end = typeof w.inventoryStart === "number" ? w.inventoryStart : w.slots.length;
    const items: WindowSnapshot["items"] = [];
    for (let i = 0; i < end; i++) {
      const it = w.slots[i];
      if (!it) continue;
      items.push({ slot: i, type: it.name, amount: it.count, name: this.itemName(it) });
    }
    return { title: componentText(this.ChatMessage, w.title), type: String(w.type ?? ""), items };
  }

  itemName(it: any): string | null {
    try {
      const n = it.customName;
      return n ? componentText(this.ChatMessage, n) : null;
    } catch {
      return null;
    }
  }

  private act(text: string) {
    this.recorder.record({ kind: "action", player: this.name, text });
  }

  async say(message: string) {
    this.act(`says "${message}"`);
    this.bot.chat(message);
    await sleep(50);
  }

  async command(cmd: string) {
    const c = cmd.replace(/^\//, "");
    this.act(`/${c}`);
    this.bot.chat(`/${c}`);
    await sleep(50);
  }

  /** Click a slot in the open window. `item` clicks the first slot containing that item type or name. */
  async click(opts: { slot?: number; item?: string; button?: "left" | "right" | "shift" }) {
    const w = this.bot.currentWindow;
    if (!w) throw new Error(`${this.name} has no window open`);
    let slot = opts.slot;
    if (slot === undefined && opts.item) {
      const want = opts.item.toLowerCase();
      const end = typeof w.inventoryStart === "number" ? w.inventoryStart : w.slots.length;
      for (let i = 0; i < end; i++) {
        const it = w.slots[i];
        if (!it) continue;
        if (it.name === itemKey(want) || (this.itemName(it) ?? "").toLowerCase().includes(want)) {
          slot = i;
          break;
        }
      }
      if (slot === undefined) throw new Error(`no slot with "${opts.item}" in window "${this.window?.title ?? ""}"`);
    }
    if (slot === undefined) throw new Error("click needs slot or item");
    const button = opts.button ?? "left";
    this.act(`clicks slot ${slot}${button !== "left" ? ` (${button})` : ""}`);
    await this.bot.clickWindow(slot, button === "right" ? 1 : 0, button === "shift" ? 1 : 0);
    await sleep(100);
  }

  async closeWindow() {
    const w = this.bot.currentWindow;
    this.act("closes window");
    if (w) this.bot.closeWindow(w);
    await sleep(50);
  }

  /** Select a hotbar slot (0-8) or the hotbar slot holding an item; moves it from the inventory if needed. */
  async hold(what: string | number) {
    this.act(`holds ${what}`);
    if (typeof what === "number") {
      this.bot.setQuickBarSlot(what);
      return;
    }
    const key = itemKey(what);
    const item = this.bot.inventory.items().find((i: any) => i.name === key || (this.itemName(i) ?? "").toLowerCase().includes(what.toLowerCase()));
    if (!item) throw new Error(`${this.name} has no ${what}`);
    await this.bot.equip(item, "hand");
  }

  async use() {
    this.act("uses held item");
    this.bot.activateItem();
    await sleep(100);
    this.bot.deactivateItem();
  }

  private blockAt(at: Vec3Like) {
    const b = this.bot.blockAt(new Vec3(at.x, at.y, at.z));
    if (!b) throw new Error(`block at ${at.x} ${at.y} ${at.z} is not loaded for ${this.name}`);
    return b;
  }

  async useOn(at: Vec3Like) {
    this.act(`right-clicks block ${at.x} ${at.y} ${at.z}`);
    await this.bot.activateBlock(this.blockAt(at));
  }

  async place(at: Vec3Like, item?: string) {
    if (item) await this.hold(item);
    this.act(`places ${item ?? "held block"} at ${at.x} ${at.y} ${at.z}`);
    const target = new Vec3(at.x, at.y, at.z);
    const faces = [new Vec3(0, -1, 0), new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
    for (const f of faces) {
      const ref = this.bot.blockAt(target.plus(f));
      if (ref && ref.boundingBox === "block") {
        await this.bot.placeBlock(ref, f.scaled(-1));
        return;
      }
    }
    throw new Error(`nothing to place against at ${at.x} ${at.y} ${at.z}`);
  }

  async dig(at: Vec3Like) {
    this.act(`digs ${at.x} ${at.y} ${at.z}`);
    await this.bot.dig(this.blockAt(at), true);
  }

  async attack(target: string) {
    const t = target.toLowerCase();
    const entity = Object.values(this.bot.entities as Record<string, any>)
      .filter((e) => e !== this.bot.entity && (e.username?.toLowerCase() === t || e.name?.toLowerCase() === t))
      .sort((a, b) => a.position.distanceTo(this.bot.entity.position) - b.position.distanceTo(this.bot.entity.position))[0];
    if (!entity) throw new Error(`${this.name} cannot see ${target}`);
    this.act(`attacks ${target}`);
    await this.bot.lookAt(entity.position.offset(0, entity.height ?? 1.6, 0), true);
    this.bot.attack(entity);
    await sleep(100);
  }

  async goto(at: Vec3Like, timeoutMs = 30_000) {
    this.act(`walks to ${at.x} ${at.y} ${at.z}`);
    const goal = new pathfinderPkg.goals.GoalNear(at.x, at.y, at.z, 1);
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.bot.pathfinder.goto(goal),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            this.bot.pathfinder.stop();
            reject(new Error(`${this.name} could not reach ${at.x} ${at.y} ${at.z} in ${timeoutMs / 1000}s`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async look(at: Vec3Like) {
    await this.bot.lookAt(new Vec3(at.x, at.y, at.z), true);
  }

  async jump() {
    this.act("jumps");
    this.bot.setControlState("jump", true);
    await sleep(300);
    this.bot.setControlState("jump", false);
  }

  setControl(state: "sneak" | "sprint", on: boolean) {
    this.act(`${on ? "starts" : "stops"} ${state === "sneak" ? "sneaking" : "sprinting"}`);
    this.bot.setControlState(state, on);
  }

  async drop(item?: string, all = false) {
    if (!item) {
      this.act("drops held item");
      await this.bot.tossStack(this.bot.heldItem);
      return;
    }
    const it = this.bot.inventory.items().find((i: any) => i.name === itemKey(item));
    if (!it) throw new Error(`${this.name} has no ${item}`);
    this.act(`drops ${all ? "all " : ""}${item}`);
    if (all) await this.bot.tossStack(it);
    else await this.bot.toss(it.type, null, 1);
  }

  async respawn() {
    this.act("respawns");
    this.bot.respawn?.();
    await sleep(300);
  }

  private stopBrain: (() => void) | null = null;

  async brain(spec: BrainSpec | null, baseDir: string) {
    this.stopBrain?.();
    this.stopBrain = null;
    if (!spec) {
      this.act("brain off");
      return;
    }
    this.act(`brain ${spec.use}`);
    this.stopBrain = await startBrain(this.bot, spec, baseDir, (t) => this.act(t));
  }

  /** Waits for the server to see the player leave. */
  async leave() {
    this.stopBrain?.();
    this.stopBrain = null;
    if (!this.bot || !this.connected) return;
    this.act("leaves");
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 3000);
      this.bot.once("end", () => {
        clearTimeout(t);
        resolve();
      });
      this.bot.quit();
    });
    this.connected = false;
  }

  /** Chat seen since `since` (ms timestamp). */
  chatSince(since: number, position?: ChatLine["position"]): ChatLine[] {
    return this.chat.filter((c) => c.at >= since && (!position || c.position === position));
  }
}
