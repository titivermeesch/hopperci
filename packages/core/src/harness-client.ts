import { Socket, connect } from "node:net";
import { EventEmitter } from "node:events";
import { sleep } from "./util.js";

export interface HarnessLog {
  level: string;
  logger: string;
  message: string;
  thrown: string | null;
  plugin: string | null;
  tick: number | null;
}
export interface HarnessEvent {
  class: string;
  name: string;
  tick: number;
  cancelled: boolean | null;
  fields: Record<string, unknown>;
}

/** Line-delimited JSON client for the HopperHarness plugin (docs/SPEC.md section 1). */
export class HarnessClient extends EventEmitter {
  private socket: Socket | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private buffer = "";
  ready = false;

  /** Point at a new address after a server restart (sandbox containers can change IP). */
  retarget(host: string) {
    this.host = host;
    this.ready = false;
  }

  constructor(private port: number, private host = "127.0.0.1") {
    super();
  }

  /** Connect, retrying until the harness is listening or `timeoutMs` passes. */
  async connect(timeoutMs = 120_000, isAlive: () => boolean = () => true): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let lastErr: unknown;
    while (Date.now() < deadline) {
      if (!isAlive()) throw new Error("server process exited before the harness came up");
      try {
        await this.open();
        return;
      } catch (e) {
        lastErr = e;
        await sleep(300);
      }
    }
    throw new Error(`harness did not come up on port ${this.port}: ${(lastErr as Error)?.message}`);
  }

  private open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const s = connect({ host: this.host, port: this.port });
      s.setEncoding("utf8");
      s.once("connect", () => {
        this.socket = s;
        s.on("data", (d: string) => this.onData(d));
        s.on("close", () => {
          this.socket = null;
          for (const p of this.pending.values()) p.reject(new Error("harness connection closed"));
          this.pending.clear();
          this.emit("close");
        });
        resolve();
      });
      s.once("error", (e) => {
        s.destroy();
        reject(e);
      });
    });
  }

  private onData(d: string) {
    this.buffer += d;
    let i: number;
    while ((i = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, i).trim();
      this.buffer = this.buffer.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.push) {
        if (msg.push === "ready") {
          this.ready = true;
          this.emit("ready");
        } else if (msg.push === "log") this.emit("log", msg.data as HarnessLog);
        else if (msg.push === "event") this.emit("event", msg.data as HarnessEvent);
        continue;
      }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error ?? "harness error"));
    }
  }

  async waitReady(timeoutMs = 60_000): Promise<void> {
    if (this.ready) return;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("harness never reported ready")), timeoutMs);
      this.once("ready", () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  call<T = any>(op: string, args: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
    if (!this.socket) return Promise.reject(new Error("harness not connected"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`harness op "${op}" timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.socket!.write(JSON.stringify({ id, op, args }) + "\n");
    });
  }

  close() {
    this.socket?.destroy();
    this.socket = null;
  }
}
