import { createRequire } from "node:module";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { ChatLine, Recorder, WindowSnapshot } from "./bot.js";
import { sleep, stripColors } from "./util.js";

const require = createRequire(import.meta.url);
// The package entry loads the native RakNet addon unconditionally; the client itself takes the pure-JS backend.
const bpSrc = join(dirname(require.resolve("bedrock-protocol/package.json")), "src");
const { Client } = require(join(bpSrc, "client"));
const Options = require(join(bpSrc, "options"));

// jsp-raknet speaks RakNet 10 without connection cookies. Geyser wants RakNet 11 and sends a cookie in
// OpenConnectionReply1 that the client must echo in OpenConnectionRequest2, like the real Bedrock client does.
{
  const bpRequire = createRequire(require.resolve("bedrock-protocol/package.json"));
  const proto = (name: string) => bpRequire(`jsp-raknet/js/protocol/${name}.js`).default;
  const req1 = proto("OpenConnectionRequest1");
  const reply1 = proto("OpenConnectionReply1");
  const req2 = proto("OpenConnectionRequest2");
  const RakClient = bpRequire("jsp-raknet/js/Client.js").Client;
  const encode1 = req1.prototype.encode;
  req1.prototype.encode = function (this: any) {
    this.protocol = 11;
    return encode1.call(this);
  };
  reply1.prototype.decode = function (this: any) {
    this.readByte();
    this.readMagic();
    this.serverGUID = this.readLong();
    this.secure = this.readBool();
    if (this.secure) this.cookie = this.readInt();
    this.mtuSize = this.readShort();
  };
  req2.prototype.encode = function (this: any) {
    this.writeByte(this.id);
    this.writeMagic();
    if (this.cookie !== undefined) {
      this.writeInt(this.cookie);
      this.writeBool(false);
    }
    this.writeAddress(this.serverAddress);
    this.writeShort(this.mtuSize);
    this.writeLong(this.clientGUID);
  };
  // jsp-raknet delivers reliable packets by message index. RakNet only guarantees order by order index per channel,
  // and Geyser does send them in a different message order; out-of-order delivery breaks the encryption counter.
  const { Connection } = bpRequire("jsp-raknet/js/Connection.js");
  const Encapsulated = proto("EncapsulatedPacket");
  const handle = Connection.prototype.handlePacket;
  Connection.prototype.handleSplit = function (this: any, packet: any) {
    if (!this.splitPackets.has(packet.splitID)) this.splitPackets.set(packet.splitID, new Map());
    const parts = this.splitPackets.get(packet.splitID);
    parts.set(packet.splitIndex, packet);
    if (parts.size !== packet.splitCount) return;
    const whole = new Encapsulated();
    whole.buffer = Buffer.concat(Array.from({ length: packet.splitCount }, (_, i) => parts.get(i).buffer));
    whole.reliability = packet.reliability;
    whole.orderIndex = packet.orderIndex;
    whole.orderChannel = packet.orderChannel;
    this.splitPackets.delete(packet.splitID);
    this.handlePacket(whole);
  };
  Connection.prototype.handlePacket = function (this: any, packet: any) {
    if (packet.split) return this.handleSplit(packet);
    if ((packet.reliability !== 3 && packet.reliability !== 7) || packet.orderIndex === undefined) return handle.call(this, packet);
    const ord = (this.hopperOrder ??= { next: new Map<number, number>(), held: new Map<number, Map<number, any>>() });
    const channel = packet.orderChannel ?? 0;
    let next = ord.next.get(channel) ?? 0;
    if (packet.orderIndex < next) return;
    const held = ord.held.get(channel) ?? new Map();
    ord.held.set(channel, held);
    held.set(packet.orderIndex, packet);
    while (held.has(next)) {
      const p = held.get(next);
      held.delete(next);
      next++;
      handle.call(this, p);
    }
    ord.next.set(channel, next);
  };
  RakClient.prototype.handleOpenConnectionReply1 = async function (this: any, buffer: Buffer) {
    this.state = 1;
    const decoded = new reply1();
    decoded.buffer = buffer;
    decoded.decode();
    const packet = new req2();
    packet.mtuSize = Math.min(decoded.mtuSize, 1400);
    packet.clientGUID = this.id;
    packet.serverAddress = this.address;
    if (decoded.secure) packet.cookie = decoded.cookie;
    packet.encode();
    return packet.buffer;
  };
}

export const BEDROCK_VERSION: string = Options.CURRENT_VERSION;

export { BEDROCK_PREFIX, bedrockName, isBedrockSpec, expectForm } from "./bedrock-shared.js";
import type { BedrockForm } from "./bedrock-shared.js";
export type { BedrockForm };


const formText = (v: unknown): string => {
  if (typeof v === "string") return stripColors(v);
  if (v && typeof v === "object" && "text" in (v as any)) return stripColors(String((v as any).text));
  return "";
};

export class BedrockPlayer {
  readonly bedrock = true;
  client: any = null;
  connected = false;
  chat: ChatLine[] = [];
  titles: { text: string; type: "title" | "subtitle"; at: number }[] = [];
  kicked: { reason: string; at: number } | null = null;
  forms: BedrockForm[] = [];
  window: WindowSnapshot | null = null;
  lastError: string | null = null;
  private leaving = false;
  /** Floodgate derives the Java UUID from the XUID, so every bot needs its own. */
  readonly xuid: string;

  constructor(public name: string, private host: string, private port: number, private recorder: Recorder) {
    this.xuid = String(BigInt("0x" + createHash("sha256").update(name).digest("hex").slice(0, 13)) + 2535000000000000n);
  }

  get bot() {
    return this.client;
  }

  async join(timeoutMs = 45_000) {
    if (!this.port) throw new Error(`${this.name} is a Bedrock player, but Bedrock is not enabled for this server (set bedrock: true in hopper.yml)`);
    this.kicked = null;
    const c = new Client({
      host: this.host,
      port: this.port,
      username: this.name,
      offline: true,
      raknetBackend: "jsp-raknet",
      useRaknetWorkers: false,
      connectTimeout: 20_000,
      version: BEDROCK_VERSION,
      delayedInit: true,
      followPort: false,
      viewDistance: 4,
      conLog: null,
    });
    this.client = c;
    const emit = c.emit.bind(c);
    c.emit = (event: string, ...args: unknown[]) => {
      if (event === "error" && c.listenerCount("error") === 0) {
        this.lastError = args[0] instanceof Error ? args[0].message : String(args[0]);
        return false;
      }
      return emit(event, ...args);
    };
    c.prependListener("session", (profile: { xuid: number | string }) => (profile.xuid = this.xuid));
    c.on("connect_allowed", () => {
      c.connect();
      c.on("network_stack_latency", (p: any) => {
        if (p.needs_response) c.queue("network_stack_latency", { timestamp: p.timestamp, needs_response: false });
      });
      c.once("resource_packs_info", () => {
        const done = { response_status: "completed", response_status_name: "resourcepackstackfinished", resourcepackids: [] };
        c.write("resource_pack_client_response", done);
        c.once("resource_pack_stack", () => c.write("resource_pack_client_response", done));
        c.queue("client_cache_status", { enabled: false });
        setTimeout(() => c.queue("request_chunk_radius", { chunk_radius: 4 }), 500);
      });
    });
    c.on("text", (p: any) => this.onText(p));
    c.on("set_title", (p: any) => {
      const text = stripColors(String(p.text ?? ""));
      if (p.type === "set_title" || p.type === "set_subtitle") {
        const type = p.type === "set_title" ? "title" : "subtitle";
        this.titles.push({ text, type, at: Date.now() });
        this.recorder.record({ kind: "title", player: this.name, text, type });
      } else if (p.type === "action_bar_message") this.addChat(text, "actionbar");
    });
    c.on("modal_form_request", (p: any) => this.onForm(p));
    c.on("disconnect", (p: any) => {
      const reason = stripColors(String(p?.message ?? p?.reason ?? (this.lastError ? `client error: ${this.lastError}` : "disconnected")));
      if (this.connected || !this.kicked) {
        this.kicked = { reason, at: Date.now() };
        this.recorder.record({ kind: "kick", player: this.name, reason });
      }
      this.connected = false;
    });
    c.on("close", () => {
      if (this.connected && !this.leaving) {
        const reason = `connection closed${this.lastError ? `: ${this.lastError}` : ""}`;
        this.kicked = { reason, at: Date.now() };
        this.recorder.record({ kind: "kick", player: this.name, reason });
      }
      this.connected = false;
    });
    c.on("error", () => {});

    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(t);
        c.removeListener("spawn", onSpawn);
        c.removeListener("disconnect", onDisconnect);
        c.removeListener("error", onError);
      };
      const fail = (e: Error) => {
        cleanup();
        try {
          c.close();
        } catch {
          // already closed
        }
        reject(e);
      };
      const onSpawn = () => {
        cleanup();
        resolve();
      };
      const onDisconnect = (p: any) => fail(new Error(`${this.name} (Bedrock) was disconnected while joining: ${stripColors(String(p?.message ?? ""))}`));
      const onError = (e: Error) => fail(new Error(`${this.name} (Bedrock) failed to join: ${e.message}`));
      const t = setTimeout(() => fail(new Error(`${this.name} (Bedrock) could not join within ${timeoutMs / 1000}s`)), timeoutMs);
      c.once("spawn", onSpawn);
      c.once("disconnect", onDisconnect);
      c.once("error", onError);
      c.init();
    });
    c.on("error", (e: Error) => (this.lastError = e.message));
    this.connected = true;
    this.recorder.record({ kind: "action", player: this.name, text: "joins from Bedrock" });
    await sleep(500);
  }

  private addChat(text: string, position: ChatLine["position"]) {
    if (!text) return;
    this.chat.push({ text, position, at: Date.now() });
    this.recorder.record({ kind: "chat", player: this.name, text, position });
  }

  private onText(p: any) {
    const msg = stripColors(String(p.message ?? ""));
    const params: string[] = (p.parameters ?? []).map((x: unknown) => stripColors(String(x)));
    switch (p.type) {
      case "chat":
      case "whisper":
        this.addChat(p.source_name ? `<${stripColors(String(p.source_name))}> ${msg}` : msg, "chat");
        break;
      case "tip":
      case "popup":
      case "jukebox_popup":
        this.addChat(msg, "actionbar");
        break;
      case "translation":
        this.addChat(params.length ? `${msg} ${params.join(" ")}`.trim() : msg, "system");
        break;
      default:
        this.addChat(msg, "system");
    }
  }

  private onForm(p: any) {
    let data: any = {};
    try {
      data = JSON.parse(p.data);
    } catch {
      return;
    }
    const type = data.type === "modal" ? "modal" : data.type === "custom_form" ? "custom_form" : "form";
    const buttons: string[] = type === "modal" ? [formText(data.button1), formText(data.button2)] : type === "form" ? (data.buttons ?? []).map(formText) : (data.content ?? []).map((el: any) => formText(el.text));
    const form: BedrockForm = {
      id: Number(p.form_id),
      type,
      title: formText(data.title),
      content: type === "custom_form" ? "" : formText(data.content),
      buttons,
      at: Date.now(),
      answered: false,
    };
    this.forms.push(form);
    this.window = { title: form.title, type: `bedrock:${type}`, items: buttons.map((b, i) => ({ slot: i, type: "button", amount: 1, name: b })) };
    this.recorder.record({ kind: "window", player: this.name, action: "open", title: form.title, items: this.window.items });
  }

  private act(text: string) {
    this.recorder.record({ kind: "action", player: this.name, text });
  }

  async say(message: string) {
    this.act(`says "${message}"`);
    this.client.queue("text", { needs_translation: false, category: "authored", type: "chat", source_name: this.name, message, xuid: this.xuid, platform_chat_id: "", has_filtered_message: false });
    await sleep(50);
  }

  async command(cmd: string) {
    const c = cmd.replace(/^\//, "");
    this.act(`/${c}`);
    const entityId = this.client.startGameData?.runtime_entity_id ?? 0n;
    this.client.queue("command_request", {
      command: `/${c}`,
      origin: { type: "player", uuid: randomUUID(), request_id: "", player_entity_id: typeof entityId === "bigint" ? entityId : BigInt(entityId) },
      internal: false,
      version: "latest",
    });
    await sleep(50);
  }

  /** Answer the newest open form: a button by index or text, a modal yes/no, custom form values, or close it. */
  async form(o: { button?: number | string; values?: unknown[]; close?: boolean }) {
    const form = [...this.forms].reverse().find((f) => !f.answered);
    if (!form) throw new Error(`${this.name} has no open form`);
    form.answered = true;
    this.window = null;
    if (o.close) {
      this.act(`closes form "${form.title}"`);
      this.client.queue("modal_form_response", { form_id: form.id, has_response_data: false, has_cancel_reason: true, cancel_reason: "closed" });
      return;
    }
    let data: unknown;
    if (form.type === "custom_form") data = o.values ?? [];
    else {
      let index = typeof o.button === "number" ? o.button : form.buttons.findIndex((b) => b.toLowerCase().includes(String(o.button ?? "").toLowerCase()));
      if (index < 0 || index >= form.buttons.length) throw new Error(`form "${form.title}" has no button ${JSON.stringify(o.button)} (buttons: ${form.buttons.join(", ")})`);
      data = form.type === "modal" ? index === 0 : index;
      this.act(`picks "${form.buttons[index]}" in form "${form.title}"`);
    }
    this.client.queue("modal_form_response", { form_id: form.id, has_response_data: true, data: JSON.stringify(data), has_cancel_reason: false });
    await sleep(100);
  }

  currentWindow(): WindowSnapshot | null {
    return this.window;
  }

  chatSince(since: number, position?: ChatLine["position"]): ChatLine[] {
    return this.chat.filter((c) => c.at >= since && (!position || c.position === position));
  }

  async closeWindow() {
    if (this.forms.some((f) => !f.answered)) await this.form({ close: true });
  }

  async leave() {
    if (!this.client || !this.connected) return;
    this.act("leaves");
    this.leaving = true;
    try {
      this.client.disconnect("leaving");
    } catch {
      this.client.close?.();
    }
    this.connected = false;
    await sleep(300);
  }

  private unsupported(what: string): never {
    throw new Error(`${what} is not supported for Bedrock players yet; use a Java player for this step`);
  }

  click(): Promise<void> {
    return this.unsupported("clicking inventory slots");
  }
  hold(): Promise<void> {
    return this.unsupported("hold");
  }
  use(): Promise<void> {
    return this.unsupported("use");
  }
  useOn(): Promise<void> {
    return this.unsupported("useOn");
  }
  place(): Promise<void> {
    return this.unsupported("place");
  }
  dig(): Promise<void> {
    return this.unsupported("dig");
  }
  attack(): Promise<void> {
    return this.unsupported("attack");
  }
  goto(): Promise<void> {
    return this.unsupported("goto");
  }
  look(): Promise<void> {
    return this.unsupported("look");
  }
  jump(): Promise<void> {
    return this.unsupported("jump");
  }
  setControl(): void {
    this.unsupported("sneak/sprint");
  }
  drop(): Promise<void> {
    return this.unsupported("drop");
  }
  respawn(): Promise<void> {
    return this.unsupported("respawn");
  }
  brain(): Promise<void> {
    return this.unsupported("brains");
  }
}

