---
sidebar_position: 7
title: HUD and clock
---

# HUD and clock

A test plugin that shows boss bars, tab list headers, nametags, holograms, particles and sounds, and prints the time it sees.

The project is in the `examples/hud-probe` folder of the Hopper repository.

## What it shows

- `expect.bossbar`, `expect.tablist`, `expect.nametag`, `expect.hologram`, `expect.particle`, `expect.sound`
- `clock:` in hopper.yml, `clock.advance` and `clock.set`

## Config

```yaml title="hopper.yml"
name: hud-probe
server:
  platform: paper
  version: "1.21.4"
plugin: build/libs/HudProbe.jar
build: gradle jar -q
clock: "2030-01-02T03:04:05Z"
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/clock.yml"
tests:
  - name: plugins see the project clock
    players: [alice]
    steps:
      - expect.console: { command: probe now, contains: "localdate=2030-01-02" }
      - expect.console: { command: probe now, contains: "instant=2030-01-02T03:0" }
      - expect.console: { command: probe now, contains: "date=2030-01-02T03:0" }
      - expect.console: { command: probe now, contains: "calendar=2030-1-2" }

  - name: advancing the clock moves plugin time
    players: [alice]
    steps:
      - clock.advance: 2d
      - expect.console: { command: probe now, contains: "localdate=2030-01-04" }
      - expect.console: { command: probe now, contains: "millis=2030-01-04" }

  - name: a test can set its own clock
    players: [alice]
    clock: "2031-06-01T12:00:00Z"
    steps:
      - expect.console: { command: probe now, contains: "localdate=2031-06-01" }
      - clock.set: "2031-12-31T23:59:50Z"
      - expect.console: { command: probe now, contains: "instant=2031-12-31T23:59:5" }

  - name: the next test is back on the project clock
    players: [alice]
    steps:
      - expect.console: { command: probe now, contains: "localdate=2030-01-02" }
```

## Run it

```bash
cd examples/hud-probe
gradle jar
hopper test --no-build
```

## What to expect

All tests pass.
