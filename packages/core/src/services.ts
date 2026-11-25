import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join, relative } from "node:path";
import { sleep } from "./util.js";

export interface ServiceSpec {
  name: string;
  image: string;
  env: Record<string, string>;
  port: number;
  ready: string | null;
  command: string[] | null;
  timeoutMs: number;
}

export interface ServiceAddress {
  host: string;
  port: number;
}

export function parseServices(raw: unknown): ServiceSpec[] {
  if (!raw) return [];
  if (typeof raw !== "object" || Array.isArray(raw)) throw new Error("services must be a mapping of name -> { image, port, ... }");
  return Object.entries(raw as Record<string, any>).map(([name, s]) => {
    if (!/^[a-z][a-z0-9_-]{0,30}$/.test(name)) throw new Error(`service name "${name}" must be lowercase letters, digits, - or _`);
    if (!s?.image || typeof s.image !== "string") throw new Error(`services.${name}.image is required`);
    const port = Number(s.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`services.${name}.port must be a port number`);
    return {
      name,
      image: s.image,
      env: Object.fromEntries(Object.entries(s.env ?? {}).map(([k, v]) => [k, String(v)])),
      port,
      ready: s.ready ? String(s.ready) : null,
      command: s.command ? [s.command].flat().map(String) : null,
      timeoutMs: Number(s.timeout ?? 120) * 1000,
    };
  });
}

/** Addresses of services started outside Hopper, handed in as HOPPER_SERVICE_<NAME>_HOST/_PORT. */
export function servicesFromEnv(specs: ServiceSpec[]): Record<string, ServiceAddress> | null {
  if (!specs.length) return {};
  const out: Record<string, ServiceAddress> = {};
  for (const s of specs) {
    const key = s.name.toUpperCase().replace(/-/g, "_");
    const host = process.env[`HOPPER_SERVICE_${key}_HOST`];
    if (!host) return null;
    out[s.name] = { host, port: Number(process.env[`HOPPER_SERVICE_${key}_PORT`] ?? s.port) };
  }
  return out;
}

const docker = (...args: string[]) => spawnSync("docker", args, { encoding: "utf8" });

function tcpOpen(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = connect({ host, port });
    const done = (ok: boolean) => {
      s.destroy();
      resolve(ok);
    };
    s.setTimeout(1000, () => done(false));
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
  });
}

export class ServiceSet {
  addresses: Record<string, ServiceAddress> = {};
  /** Where the Hopper process itself reaches each service (the container IP in sandbox mode). */
  reachable: Record<string, ServiceAddress> = {};
  private containers: { name: string; container: string }[] = [];

  constructor(private specs: ServiceSpec[], private logDir: string) {}

  get empty() {
    return this.specs.length === 0;
  }

  /**
   * Start every service. `network` set: join that docker network (sandbox mode), address = service name.
   * Otherwise publish the port on 127.0.0.1.
   */
  async start(network: string | null): Promise<void> {
    const id = Math.random().toString(36).slice(2, 7);
    for (const s of this.specs) {
      const container = `hopper-svc-${id}-${s.name}`;
      const args = ["run", "-d", "--rm", "--name", container];
      if (network) args.push("--network", network, "--network-alias", s.name);
      else args.push("-p", `127.0.0.1::${s.port}`);
      for (const [k, v] of Object.entries(s.env)) args.push("-e", `${k}=${v}`);
      args.push(s.image, ...(s.command ?? []));
      const r = docker(...args);
      if (r.status !== 0) throw new Error(`service ${s.name}: docker run failed: ${r.stderr.trim()}`);
      this.containers.push({ name: s.name, container });
      let address: ServiceAddress;
      if (network) {
        const ip = docker("inspect", "-f", `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`, container).stdout.trim();
        address = { host: s.name, port: s.port };
        this.reachable[s.name] = { host: ip, port: s.port };
        await this.waitReady(s, container, ip, s.port);
      } else {
        const mapped = docker("port", container, String(s.port)).stdout.trim().split("\n")[0];
        const port = Number(mapped.split(":").pop());
        address = { host: "127.0.0.1", port };
        this.reachable[s.name] = address;
        await this.waitReady(s, container, "127.0.0.1", port);
      }
      this.addresses[s.name] = address;
    }
  }

  private async waitReady(s: ServiceSpec, container: string, host: string, port: number) {
    const deadline = Date.now() + s.timeoutMs;
    const re = s.ready ? new RegExp(s.ready) : null;
    while (Date.now() < deadline) {
      const state = docker("inspect", "-f", "{{.State.Running}}", container).stdout.trim();
      if (state !== "true") throw new Error(`service ${s.name} exited while starting:\n${docker("logs", "--tail", "30", container).stderr}`);
      if (re) {
        const logs = docker("logs", container);
        if (re.test(logs.stdout + logs.stderr)) {
          if (host && (await tcpOpen(host, port))) return;
        }
      } else if (host && (await tcpOpen(host, port))) return;
      await sleep(500);
    }
    throw new Error(`service ${s.name} was not ready within ${s.timeoutMs / 1000}s`);
  }

  stop(runDir: string): { name: string; image: string; logFile: string }[] {
    const out: { name: string; image: string; logFile: string }[] = [];
    if (!this.containers.length) return out;
    mkdirSync(this.logDir, { recursive: true });
    for (const c of this.containers) {
      const logs = docker("logs", c.container);
      const file = join(this.logDir, `${c.name}.log`);
      writeFileSync(file, (logs.stdout ?? "") + (logs.stderr ?? ""));
      docker("rm", "-f", c.container);
      out.push({ name: c.name, image: this.specs.find((s) => s.name === c.name)!.image, logFile: relative(runDir, file) });
    }
    this.containers = [];
    return out;
  }
}

const TEMPLATE_DIR = ".hopper-templates";

/** At prepare time: keep a copy of every text file under `files:` that mentions {{services.…}}. */
export function keepTemplates(serverDir: string, targets: string[]) {
  for (const t of targets) {
    const full = join(serverDir, t);
    const files = existsSync(full) && statSync(full).isDirectory() ? walk(full) : [full];
    for (const f of files) {
      if (!existsSync(f) || statSync(f).size > 2_000_000) continue;
      const text = readFileSync(f, "utf8");
      if (!text.includes("{{services.")) continue;
      const keep = join(serverDir, TEMPLATE_DIR, relative(serverDir, f));
      mkdirSync(join(keep, ".."), { recursive: true });
      writeFileSync(keep, text);
    }
  }
}

export function renderTemplates(serverDir: string, addresses: Record<string, ServiceAddress>) {
  const dir = join(serverDir, TEMPLATE_DIR);
  if (!existsSync(dir)) return;
  for (const f of walk(dir)) {
    const lookup = (m: string, name: string) => {
      const a = addresses[name];
      if (!a) throw new Error(`files: ${m} refers to an unknown service "${name}"`);
      return a;
    };
    const text = readFileSync(f, "utf8")
      .replace(/(["'])\{\{\s*services\.([a-z0-9_-]+)\.port\s*\}\}\1/g, (m, _q, name) => String(lookup(m, name).port))
      .replace(/\{\{\s*services\.([a-z0-9_-]+)\.(host|port)\s*\}\}/g, (m, name, field) => {
      const a = addresses[name];
      if (!a) throw new Error(`files: ${m} refers to an unknown service "${name}"`);
      return String(field === "host" ? a.host : a.port);
    });
    writeFileSync(join(serverDir, relative(dir, f)), text);
  }
}

function walk(d: string): string[] {
  const out: string[] = [];
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
