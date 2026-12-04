---
sidebar_position: 7
title: Performance and load tests
---

# Performance and load tests

Hopper measures the server during every run, and load tests put it under pressure on purpose.

## What Hopper measures

The harness samples the server every 2 seconds while it runs, and every second during a load test:

| Metric | Meaning |
|---|---|
| TPS | ticks per second, measured from the start time of each tick (20 is full speed) |
| MSPT avg / p95 / max | how long Paper spent on each tick, in milliseconds (50 ms is a full tick) |
| Longest tick gap | the longest time between two tick starts, on every server version |
| Heap | memory in use and the maximum (`server.memory`) |
| CPU | the server process, in percent of one core (200% = two cores busy), and the whole machine |
| GC | milliseconds spent in garbage collection |
| Threads, players, entities, loaded chunks | counts at each sample |

`hopper test` prints a summary line per server:

```text
paper-1.21.4       tps min 20 avg 20 · mspt avg 5.22 p95 14.75 max 315.76 · heap 517.3 MB · cpu avg 128.7% max 226.7% · gc 42 ms
```

`result.json` holds every sample under
`cells[].metrics`. Paper reports tick durations from 1.15 on. On older servers MSPT shows `-` and Hopper falls
back to the longest tick gap.

## Load tests

A load test joins many bots, keeps them busy, and fails when the server crosses a limit:

```yaml title="hopper/tests/load-shop.yml"
name: 30 players browsing the shop
load:
  bots: 30
  join: 15s            # spread the joins over 15 seconds
  duration: 30s        # then keep everyone online for 30 seconds
  prefix: shop         # bot names shop0_k3f, shop1_k3f, ...
  commands: ["/balance"]          # each bot runs these once, after joining
  loop: ["/shop", "/balance"]     # then these, one every `every`, with jitter
  every: 3s
  brain: wander                   # what bots do between commands
limits:
  tps: { min: 18 }
  mspt: { p95: 50 }
  heapMb: { max: 2048 }
  disconnects: 0
  joinFailures: 0
```

```text
  30 players browsing the shop (paper-1.21.4)
    bots 30/30 joined
    tps min 20 avg 20 · mspt avg 4.27 p95 15.61 max 30.12 · heap 565.6 MB · cpu avg 60.39% max 198.03% · gc 43 ms
    ■ tps.min >= 18  actual 20
    ■ mspt.p95 <= 50  actual 15.61
    ■ heapMb.max <= 2048  actual 565.6
    ■ disconnects <= 0  actual 0
    ■ joinFailures <= 0  actual 0
```

Hopper checks the limits against the samples taken after every bot joined. A load test can start with normal
`steps:` (to set up an arena, for example). Those steps run before the bots join.

### `load`

| Field | Default | Meaning |
|---|---|---|
| `bots` | required | number of bots, 1 to 1000 |
| `join` | 250 ms per bot, at most 60 s | time over which the bots join |
| `duration` | `60s` | how long the load runs after the joins |
| `prefix` | `load` | start of each bot name, up to 6 characters |
| `commands` | `[]` | chat or commands each bot sends once after joining |
| `loop` | `[]` | chat or commands each bot sends in turn, one every `every` |
| `every` | `5s` | interval for `loop`, varied by 25% per bot |
| `brain` | none | a [brain](./bots-that-play.md) for every bot |
| `sample` | `1s` | metrics interval |
| `botsPerProcess` | `20` | bots per helper process. Hopper spreads bots over processes so keepalives don't time out |

### `limits`

| Limit | Fails when |
|---|---|
| `tps: { min, avg }` | lowest or average TPS falls below the value |
| `mspt: { avg, p95, max }` | tick time goes above the value, in ms |
| `heapMb: { max }` | heap use goes above the value |
| `cpu: { avg, max }` | server CPU goes above the value, in percent of one core |
| `gcMs: { max }` | total GC time goes above the value |
| `entities: { max }` | entity count goes above the value |
| `disconnects` | more bots dropped out than allowed |
| `joinFailures` | more bots failed to join than allowed |
| `pluginErrors` | your plugin logged more errors with stack traces than allowed |

Each limit shows up as a step in the report, so you see every number, not only the first one that failed.

## Reading the numbers

- **TPS below 20** means the server can't keep up. Players feel it as lag and rubber-banding.
- **MSPT p95 above 50** means at least one tick in twenty runs long. Watch p95 and max more than the average:
  one 300 ms tick every few seconds feels worse than a steady 30.
- **A max far above p95** during a run tends to come from a scheduled task: a save, a leaderboard refresh, a
  database flush on the main thread.
- **Heap that climbs and never drops** across a long load test points at a leak. Run the test longer
  (`duration: 10m`) and compare the start and end of the heap chart.
- **CPU around 100%** with low TPS means one thread does all the work, usually the main thread.

## Tips

- Run load tests on fixed hardware, because the numbers depend on your machine.
- Keep load tests in their own files and run them on their own with `hopper test --filter "players browsing"`,
  or on a low priority schedule, since they take minutes.
- Spark works next to Hopper: add `modrinth:spark` under `plugins:` and run `spark profiler` through
  `console:` steps to get a profile of the hot path.
