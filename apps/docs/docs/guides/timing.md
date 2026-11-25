---
sidebar_position: 6
title: Timing
---

# Timing

## Prefer expectations over waits

Expectations retry until they pass, so this is enough:

```yaml
- alice: /home
- expect.player: { name: alice, near: { at: [100, 64, 100], radius: 2 } }
```

A `wait` makes tests slower and still flaky on a busy machine. Use it only when you need time to pass, such as
a cooldown.

## Cooldowns and timers with tick control

On Paper and Purpur 1.20.3 and newer (not Folia), freeze the game clock and step it by hand. Your plugin's repeating tasks and cooldowns then
run the number of ticks you ask for, however slow the machine is:

```yaml
- tick.freeze
- alice: /kit daily
- alice: /kit daily
- expect.chat: { player: alice, contains: "wait 60 seconds" }
- tick.step: 1200          # 60 seconds of game time
- alice: /kit daily
- expect.inventory: { player: alice, has: bread }
- tick.unfreeze
```

`tick.step` returns once the server has run the ticks. Tasks your plugin schedules with the Bukkit scheduler
follow the game clock; tasks that use Java timers or `System.currentTimeMillis()` do not. Shorten those through
your plugin's config in `files:` instead.

## Waits

```yaml
- wait: 20t     # ticks (50 ms each)
- wait: 1.5s
- wait: 200ms
```

## Timeouts

| Where | Example | Applies to |
|---|---|---|
| hopper.yml | `timeout: 5s` | every expectation in the project |
| test | `timeout: 10s` | every expectation in that test |
| step | `expect.chat: { ..., timeout: 20s }` | that step |
