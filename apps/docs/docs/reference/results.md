---
sidebar_position: 4
title: Result format
---

# Result format

`hopper test --json` prints, and every run writes, a `RunResult`:

```ts
interface RunResult {
  id: string;
  project: string;
  startedAt: string;
  finishedAt: string;
  status: "passed" | "failed" | "errored" | "skipped";
  plugin: { name: string; version: string; file: string } | null;
  cells: CellResult[];          // one per platform and version
  summary: { passed: number; failed: number; errored: number; skipped: number; durationMs: number };
  coverage?: {
    plugin: string;
    commands: { name: string; aliases: string[]; uses: number; tests: string[] }[];
    events: { name: string; fired: number }[];
    percent: number;            // share of plugin.yml commands used at least once
  };
}

interface CellResult {
  key: string;                  // "paper-1.21.4"
  platform: string;
  version: string;
  serverBuild: string | null;   // "1.21.4-232"
  status: Status;
  bootMs: number;
  durationMs: number;
  error: string | null;         // the server failed to boot or crashed
  tests: TestResult[];
  pluginErrors: LogEntry[];     // stack traces from the plugin under test
  watchdog: string[];           // Paper watchdog stall lines
  servers?: { name: string; role: "proxy" | "backend"; platform: string; version: string; logFile: string }[];  // proxy networks
  services?: { name: string; image: string; logFile: string }[];
  metrics?: PerfSample[];       // every 2 s while the server ran
  metricsSummary?: PerfSummary;
  logFile: string;              // relative to the run folder
}

interface PerfSample {
  t: number; tick: number;
  tps: number | null; maxTickGapMs: number | null;
  msptAvg: number | null; msptP95: number | null; msptMax: number | null;
  heapUsedMb: number; heapMaxMb: number;
  cpuProcessPct: number | null; cpuSystemPct: number | null;   // percent of one core / whole machine
  gcMs: number; threads: number; players: number; entities: number | null; chunks: number | null;
  bots?: number;                // load tests: bots online
}

interface TestResult {
  file: string;
  name: string;
  status: Status;
  durationMs: number;
  error: string | null;
  steps: { index: number; label: string; status: Status; durationMs: number; tick: number | null; error: string | null; actual?: unknown }[];
  timeline: TimelineEntry[];    // chat, titles, windows, actions, events, logs, console output, kicks
  attempts?: number;            // > 1 when retried
  flaky?: boolean;              // failed, then passed on a retry
  screenshots?: { step: number; player: string; file: string; caption: string }[];
  server?: string;              // proxy networks: backend the test started on
  perf?: {                      // load tests
    bots: { requested: number; joined: number; failed: number; disconnected: number; kicks: Record<string, number> };
    durationMs: number;
    samples: PerfSample[];
    summary: PerfSummary;
    limits: { metric: string; limit: number; actual: number | null; ok: boolean }[];
  };
}
```

## Status

| Status | Meaning |
|---|---|
| <span class="wool wool-green"></span>`passed` | every step passed and the plugin logged no errors |
| <span class="wool wool-red"></span>`failed` | a step or expectation failed, or the plugin logged an error |
| <span class="wool wool-purple"></span>`errored` | the test could not run: invalid file, bot could not join, server crashed |
| `skipped` | not run |

The source of truth for these types is `packages/core/src/results.ts`.
