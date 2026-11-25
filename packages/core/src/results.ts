// Source of truth for the run result format (result.json).

export type Status = "passed" | "failed" | "errored" | "skipped";

export interface RunResult {
  id: string;
  project: string;
  startedAt: string; // ISO
  finishedAt: string; // ISO
  status: Status;
  plugin: { name: string; version: string; file: string } | null;
  cells: CellResult[];
  summary: { passed: number; failed: number; errored: number; skipped: number; durationMs: number };
  coverage?: Coverage; // what the tests exercised of the plugin under test
}

export interface Coverage {
  plugin: string;
  commands: { name: string; aliases: string[]; uses: number; tests: string[] }[]; // from plugin.yml; uses counted across all cells
  events: { name: string; fired: number }[]; // the plugin's own Event classes, if any were seen
  percent: number; // share of plugin.yml commands used at least once, 0-100
}

/** One cell of the version x platform matrix: one server boot, all tests run against it. */
export interface CellResult {
  key: string; // "paper-1.21.4"
  platform: string;
  version: string;
  serverBuild: string | null; // "1.21.4-232"
  status: Status;
  bootMs: number;
  durationMs: number;
  error: string | null; // set when the server failed to boot or the cell crashed
  tests: TestResult[];
  pluginErrors: LogEntry[]; // WARN/ERROR with stack traces attributed to the plugin under test, whole cell
  watchdog: string[]; // Paper watchdog lines ("has not responded for 10 seconds"): real main-thread stalls
  metrics?: PerfSample[]; // sampled every few seconds while the cell ran
  metricsSummary?: PerfSummary;
  servers?: { name: string; role: "proxy" | "backend"; platform: string; version: string; logFile: string; metricsSummary?: PerfSummary }[]; // multi-server networks
  services?: { name: string; image: string; logFile: string }[]; // databases and other containers started for the cell
  compat?: { set: string; plugins: string[] }; // compatibility suite this cell runs alongside (key ends in +<set>)
  logFile: string; // relative path of the server log inside the run dir
}

export interface TestResult {
  file: string; // relative to tests dir
  name: string;
  status: Status;
  durationMs: number;
  error: string | null; // first failure message
  steps: StepResult[];
  timeline: TimelineEntry[];
  perf?: PerfResult; // load tests only
  attempts?: number; // > 1 when retried (hopper.yml retries)
  flaky?: boolean; // failed first, passed on a retry
  screenshots?: { step: number; player: string; file: string; caption: string; source?: "client" | "renderer" }[]; // png paths relative to the run dir
  video?: { file: string; caption: string; offsetMs: number }; // mp4 from the camera; offsetMs = test time when recording started
  server?: string; // multi-server networks: backend the test started on
  findings?: Finding[]; // fuzz tests
  soak?: SoakResult; // soak tests
}

/** A problem a fuzz test found, with the command that reproduces it. */
export interface Finding {
  kind: "exception" | "kick" | "watchdog" | "permission" | "negative-amount" | "invariant";
  command: string; // e.g. "/pay fuzz_t -50"
  as: "op" | "player";
  message: string;
  output: string[]; // chat the player got back
}

export interface SoakResult {
  cycles: number;
  each: string;
  samples: { cycle: number; heapMb: number; listeners: number | null; tasks: number | null; threads: number }[];
  heapGrowthMb: number | null;
  leakedPlayers: string[];
  limits: PerfLimitResult[];
}

/** One metrics sample from the harness. Rates and percentiles cover the ticks since the previous sample. */
export interface PerfSample {
  t: number; // ms since the sampling started
  tick: number;
  tps: number | null; // measured from tick start times
  maxTickGapMs: number | null; // longest gap between two tick starts
  msptAvg: number | null; // Paper tick durations
  msptP95: number | null;
  msptMax: number | null;
  heapUsedMb: number;
  heapMaxMb: number;
  cpuProcessPct: number | null; // percent of one core
  cpuSystemPct: number | null;
  gcMs: number; // GC time since the previous sample
  threads: number;
  players: number;
  entities: number | null;
  chunks: number | null;
  bots?: number; // load tests: bots connected
}

export interface PerfSummary {
  samples: number;
  tpsMin: number | null;
  tpsAvg: number | null;
  msptAvg: number | null;
  msptP95: number | null;
  msptMax: number | null;
  heapMaxMb: number | null;
  cpuAvgPct: number | null;
  cpuMaxPct: number | null;
  gcMs: number;
  entitiesMax: number | null;
  chunksMax: number | null;
}

export interface PerfLimitResult {
  metric: string; // "tps.min", "mspt.p95", "heapMb.max", "cpu.avg", "disconnects", "pluginErrors"
  limit: number;
  actual: number | null;
  ok: boolean;
}

export interface PerfResult {
  bots: { requested: number; joined: number; failed: number; disconnected: number; kicks: Record<string, number> };
  durationMs: number;
  samples: PerfSample[];
  summary: PerfSummary;
  limits: PerfLimitResult[];
}

export interface StepResult {
  index: number;
  label: string; // human-readable, e.g. "alice: /shop" or "expect.chat alice contains Purchased"
  status: Status;
  durationMs: number;
  tick: number | null; // server tick when the step started
  at?: number; // ms since the test started
  error: string | null;
  /** For failed expectations: what was actually observed (last value seen while retrying). */
  actual?: unknown;
}

/** Everything that happened during a test, in order. Used for the replay view. */
export type TimelineEntry =
  | { t: number; tick: number | null; kind: "chat"; player: string; text: string; position: "chat" | "system" | "actionbar" }
  | { t: number; tick: number | null; kind: "title"; player: string; text: string; type: "title" | "subtitle" }
  | { t: number; tick: number | null; kind: "window"; player: string; action: "open" | "close"; title?: string; items?: { slot: number; type: string; amount: number; name: string | null }[] }
  | { t: number; tick: number | null; kind: "action"; player: string | null; text: string }
  | { t: number; tick: number | null; kind: "event"; name: string; fields: Record<string, unknown> }
  | { t: number; tick: number | null; kind: "log"; level: string; message: string; thrown: string | null; plugin: string | null }
  | { t: number; tick: number | null; kind: "console"; command: string; output: string[] }
  | { t: number; tick: number | null; kind: "kick"; player: string; reason: string }
  | { t: number; tick: number | null; kind: "position"; player: string; x: number; y: number; z: number; world: string };

export interface LogEntry {
  level: string;
  logger: string;
  message: string;
  thrown: string | null;
  plugin: string | null;
  tick: number | null;
}

export function emptySummary() {
  return { passed: 0, failed: 0, errored: 0, skipped: 0, durationMs: 0 };
}
