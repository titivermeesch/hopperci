import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, platform, arch, release } from "node:os";
import { dirname, join } from "node:path";
import pc from "picocolors";

// Crash reports for the CLI itself, sent to Sentry without the SDK so startup stays fast and the payload stays
// ours to scrub. Plugin errors and server output are never sent.

// The Sentry DSN of the Hopper project. It can only send events, so it is safe to publish. Empty turns reporting off.
const BUILT_IN_DSN = "https://074702d84cc37c4f5657b110aa95b177@o4512695451058176.ingest.de.sentry.io/4512695458791504";
const DSN = process.env.HOPPER_SENTRY_DSN ?? BUILT_IN_DSN;
const CONFIG = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "hopper", "telemetry.json");
const ENV_CODES = new Set(["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EACCES", "EPERM", "ENOSPC", "EROFS", "EMFILE"]);

interface Settings {
  enabled?: boolean;
  noticeShown?: boolean;
  installId?: string;
}

function read(): Settings {
  try {
    return JSON.parse(readFileSync(CONFIG, "utf8"));
  } catch {
    return {};
  }
}

function write(s: Settings) {
  try {
    mkdirSync(dirname(CONFIG), { recursive: true });
    writeFileSync(CONFIG, JSON.stringify(s, null, 2) + "\n");
  } catch {
    // a read-only home must not break the CLI
  }
}

const envOff = () => ["1", "true", "yes"].includes(String(process.env.HOPPER_NO_TELEMETRY ?? process.env.DO_NOT_TRACK ?? "").toLowerCase());

export function telemetryEnabled(): boolean {
  return !!DSN && !envOff() && read().enabled !== false;
}

export function telemetryStatus(): string {
  if (!DSN) return "off: this build has no crash report address";
  if (envOff()) return `off: ${process.env.HOPPER_NO_TELEMETRY ? "HOPPER_NO_TELEMETRY" : "DO_NOT_TRACK"} is set`;
  return read().enabled === false ? "off: turned off with hopper telemetry off" : "on: crash reports and usage counts of the CLI are sent";
}

export function telemetryNotice() {
  if (!telemetryEnabled()) return;
  const s = read();
  if (s.noticeShown) return;
  process.stderr.write(pc.dim("hopper sends crash reports and anonymous usage counts of the CLI (commands, features used, test counts; no plugin code,\npaths, names or server output).\nTurn it off with `hopper telemetry off` or HOPPER_NO_TELEMETRY=1.\n\n"));
  write({ ...s, noticeShown: true });
}

export async function cmdTelemetry(argv: string[], version: string): Promise<number> {
  const [sub] = argv;
  if (sub === "on" || sub === "off") {
    write({ ...read(), enabled: sub === "on", noticeShown: true });
    console.log(`crash reports and usage counts ${sub}`);
    return 0;
  }
  if (sub === "test") {
    if (!telemetryEnabled()) {
      console.log(telemetryStatus());
      return 1;
    }
    await captureException(new Error(`test crash report from hopper telemetry test, home ${homedir()}/secret`), "telemetry", version);
    console.log("sent a test crash report");
    return 0;
  }
  console.log(telemetryStatus());
  return sub && sub !== "status" ? 1 : 0;
}

const home = homedir();

export function scrub(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi, "<url>")
    .replace(/\b[\w.-]+@[\w.-]+:[^\s'"]*/g, "<remote>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "<email>")
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, "<ip>")
    .split(home)
    .join("~")
    .replace(/(~|[A-Za-z]:)?([\\/][^\s\\/'"`:()]+)+[\\/]?/g, (m) => (/node_modules|hopperci|@hopperci/.test(m) ? frameFile(m) : "<path>"));
}

function frameFile(file: string): string {
  const f = file.replace(/^file:\/\//, "").replace(/\\/g, "/");
  const own = /node_modules\/(@hopperci\/[^/]+|[^/@]*hopperci[^/]*)\/(.+)$/.exec(f);
  if (own) return `${own[1].replace(/^@hopperci\//, "")}/${own[2]}`;
  const nm = f.lastIndexOf("/node_modules/");
  if (nm >= 0) return f.slice(nm + 1);
  const pkg = /(?:@hopperci|packages)\/([^/]+)\/(.+)$/.exec(f);
  if (pkg) return `${pkg[1]}/${pkg[2]}`;
  if (f.startsWith("node:")) return f;
  return "<path>";
}

function frames(stack: string | undefined) {
  const out: { function?: string; filename: string; lineno?: number; colno?: number; in_app: boolean }[] = [];
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const m = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    if (!m) continue;
    const filename = frameFile(m[2]);
    out.push({ function: m[1], filename, lineno: Number(m[3]), colno: Number(m[4]), in_app: !filename.startsWith("node_modules/") && !filename.startsWith("node:") && filename !== "<path>" });
  }
  return out.reverse();
}

/** Whether Node's parseArgs rejected the command line, such as an unknown flag. */
export function isUsageError(e: unknown): boolean {
  return e instanceof Error && String((e as { code?: string }).code).startsWith("ERR_PARSE_ARGS_");
}

/**
 * Whether an error looks like a Hopper bug. A plain Error that Hopper's own code throws carries a message meant for
 * the user (a missing build, a sha mismatch) and stays local, as do config mistakes, wrong flags and the machine's own
 * problems (network, permissions, disk). Type errors and errors thrown inside libraries or Node are reported.
 */
export function reportable(e: unknown, isUserError: (e: unknown) => boolean): boolean {
  if (!(e instanceof Error) || isUserError(e) || isUsageError(e)) return false;
  const code = (e as { code?: string }).code;
  if (code && ENV_CODES.has(code)) return false;
  if (e.name !== "Error") return true;
  const top = frames(e.stack).at(-1);
  return !top?.in_app;
}

export async function captureException(e: unknown, command: string | undefined, version: string): Promise<void> {
  if (!telemetryEnabled()) return;
  const m = /^(https?):\/\/([^@]+)@([^/]+)(\/.*)?\/(\d+)$/.exec(DSN);
  if (!m) return;
  const [, proto, key, host, prefix = "", project] = m;
  const err = e instanceof Error ? e : new Error(String(e));
  const eventId = randomUUID().replace(/-/g, "");
  const event = {
    event_id: eventId,
    timestamp: Date.now() / 1000,
    platform: "node",
    level: "error",
    release: `hopperci@${version}`,
    environment: "cli",
    tags: { command: command ?? "none", os: platform(), arch: arch(), node: process.versions.node },
    contexts: { os: { name: platform(), version: release() }, runtime: { name: "node", version: process.versions.node } },
    exception: { values: [{ type: err.name, value: scrub(err.message).slice(0, 2000), stacktrace: { frames: frames(err.stack) } }] },
  };
  const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
  await fetch(`${proto}://${host}${prefix}/api/${project}/envelope/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${key}, sentry_client=hopper-cli/${version}` },
    body,
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}

// Usage metrics: one Sentry transaction per command, tagged with the features the run used. Counts and tags only.

type Tags = Record<string, string | number | boolean>;
const usage: { tags: Tags; measurements: Record<string, number> } = { tags: {}, measurements: {} };

export function noteUsage(tags: Tags, measurements: Record<string, number> = {}) {
  Object.assign(usage.tags, tags);
  Object.assign(usage.measurements, measurements);
}

function installId(): string {
  const s = read();
  if (s.installId) return s.installId;
  const id = randomUUID();
  write({ ...s, installId: id });
  return id;
}

const hex = (n: number) => randomUUID().replace(/-/g, "").slice(0, n);

export async function trackCommand(command: string, startedAt: number, exitCode: number, version: string): Promise<void> {
  if (!telemetryEnabled()) return;
  const m = /^(https?):\/\/([^@]+)@([^/]+)(\/.*)?\/(\d+)$/.exec(DSN);
  if (!m) return;
  const [, proto, key, host, prefix = "", project] = m;
  const eventId = hex(32);
  const tags: Record<string, string> = {
    command,
    outcome: exitCode === 0 ? "ok" : exitCode === 1 ? "failed" : "error",
    os: platform(),
    arch: arch(),
    node: process.versions.node,
    ci: String(!!process.env.CI),
  };
  for (const [k, v] of Object.entries(usage.tags)) tags[k] = String(v);
  const event = {
    event_id: eventId,
    type: "transaction",
    transaction: `hopper ${command}`,
    transaction_info: { source: "custom" },
    start_timestamp: startedAt / 1000,
    timestamp: Date.now() / 1000,
    platform: "node",
    release: `hopperci@${version}`,
    environment: "cli",
    user: { id: installId() },
    tags,
    measurements: Object.fromEntries(Object.entries(usage.measurements).map(([k, v]) => [k, { value: v, unit: "none" }])),
    contexts: { trace: { trace_id: hex(32), span_id: hex(16), op: "cli.command", status: exitCode === 0 ? "ok" : "unknown_error" } },
    spans: [],
  };
  const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }), JSON.stringify({ type: "transaction" }), JSON.stringify(event)].join("\n");
  await fetch(`${proto}://${host}${prefix}/api/${project}/envelope/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${key}, sentry_client=hopper-cli/${version}` },
    body,
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});
}
