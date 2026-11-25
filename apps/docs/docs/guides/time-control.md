---
sidebar_position: 7
title: Time control
---

# Time control

Plugins with daily rewards, scheduled commands, seasonal events or expiring bans read the wall clock. Hopper lets
you set and move that clock, so you can test "on December 24th at midnight" without waiting for it.

```yaml title="hopper.yml"
clock: "2030-01-02T03:04:05Z"
```

```yaml title="hopper/tests/daily.yml"
tests:
  - name: the daily reward resets at midnight
    players: [alice]
    clock: "2030-01-02T23:59:50Z"
    steps:
      - alice: /daily
      - expect.chat: { player: alice, contains: "already claimed" }
      - clock.advance: 15s
      - alice: /daily
      - expect.inventory: { player: alice, has: diamond }

  - name: the advent calendar opens on the 24th
    players: [alice]
    steps:
      - clock.set: "2030-12-24T08:00:00Z"
      - alice: /advent
      - expect.window: { player: alice, title: "Day 24" }
```

| Where | What it does |
|---|---|
| `clock:` in hopper.yml | every test starts at that time (the clock keeps running from there) |
| `clock:` on a test | that test starts at its own time |
| `clock.set: <date-time>` | jump to a time |
| `clock.advance: <duration>` | move forward (or back with a minus): `90s`, `15m`, `2h`, `3d`, `1w` |

Write times as ISO 8601. A time without a zone counts as UTC. Each test starts again from the hopper.yml clock (or
real time), whatever the previous test did.

## What moves

Hopper rewrites wall-clock reads in your plugin's classes and the libraries shaded into its jar:

- `System.currentTimeMillis()`
- `new Date()`
- `Instant.now()`, `LocalDateTime.now()`, `LocalDate.now()`, `ZonedDateTime.now()` and the other `java.time` `now()` methods
- `Clock.systemUTC()`, `Clock.systemDefaultZone()`
- `Calendar.getInstance()`

The server itself keeps real time. Ticks, the watchdog, world time and `System.nanoTime()` stay as they are, so
moving the clock a week forward does not make the server think it hung.

Libraries a plugin loads through `libraries:` in plugin.yml see the moved clock too. Code outside plugins (the
server, the JDK) does not, so a plugin that asks the database for `NOW()` gets the database's real time.

## How it works

When hopper.yml or any test uses `clock`, Hopper starts each server with a small Java agent (`-javaagent`). The
agent rewrites the calls above as plugin classes load. Runs that never use `clock` don't load the agent.
