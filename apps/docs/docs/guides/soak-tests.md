---
title: Soak tests
---

# Soak tests

Some bugs only show after hours on a live server: a plugin that keeps every player who ever joined, registers a new
listener on every join, or starts a task it never stops. A soak test repeats a cycle many times and compares the
server at the start with the server at the end.

```yaml title="hopper/tests/soak.yml"
name: players joining and leaving do not leak
soak:
  cycles: 60
  each: join-leave
limits:
  heapGrowthMb: 64
  leakedPlayers: 0
  listenersGrowth: 0
  tasksGrowth: 0
  pluginErrors: 0
```

```text
  players joining and leaving do not leak (paper-1.21.4): 60 cycles of join-leave, heap +21.5 MB after GC
    ■ heapGrowthMb <= 64  actual 21.5
    ■ leakedPlayers <= 0  actual 60
    ■ listenersGrowth <= 0  actual 60
    ■ pluginErrors <= 0  actual 0
```

That output comes from `examples/leaky-plugin`, which keeps every player in a static list and registers a listener
on each join. ExampleShop passes the same test with 0 leaked players.

## `soak`

| Field | Default | Meaning |
|---|---|---|
| `cycles` | `100` | how many times to repeat, 3 to 10000 |
| `each` | `join-leave` | `join-leave` (bots join and quit), `reload` (runs `/reload confirm`), or a list of steps |
| `players` | `1` | bots per join-leave cycle |

With a list of steps, each cycle runs them once:

```yaml
soak:
  cycles: 200
  each:
    - console: shop restock
    - console: shop clear
```

Paper does not support `/reload`, and many plugins break on it. `each: reload` tells you how yours behaves when a
server owner runs it anyway.

## What Hopper measures

Before the first cycle and a dozen times during the test, Hopper forces a garbage collection and reads:

| Limit | Fails when |
|---|---|
| `heapGrowthMb` | heap in use after GC grew more than this between the first and last third of the test |
| `leakedPlayers` | players that quit are still in memory after a GC. Hopper tracks each player that leaves with a weak reference, so this count is exact |
| `listenersGrowth` | your plugin has more registered event listeners than at the start |
| `tasksGrowth` | your plugin has more scheduled tasks than at the start (not on Folia) |
| `threadsGrowth` | the server has more threads than at the start |
| `pluginErrors` | your plugin logged errors with stack traces |

Without `limits`, Hopper uses `heapGrowthMb: 64`, `leakedPlayers: 0`, `listenersGrowth: 0`, `tasksGrowth: 0` and
`pluginErrors: 0`. Each limit shows up as a step in the report.

Sixty join-leave cycles take under a minute.
