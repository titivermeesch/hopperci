---
sidebar_position: 3
title: Version matrix
---

# Version matrix

No plugin of its own: vanilla checks on five Paper versions from 1.8.8 to 1.21.4. Use it to see how Hopper handles old and new servers.

The project is in the `examples/vanilla-matrix` folder of the Hopper repository.

## What it shows

- The same tests on 1.8.8, 1.12.2, 1.16.5, 1.20.4 and 1.21.4
- Two fighter bots in a PvP duel
- A custom brain module (`hopper/tests/brains/greeter.mjs`)

## Config

```yaml title="hopper.yml"
name: vanilla-matrix
server:
  memory: 1G
  platform: paper
  version: ["1.8.8", "1.12.2", "1.16.5", "1.20.4", "1.21.4"]
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/pvp.yml"
name: two fighters settle it
players: [red, blue]
retries: 1   # a fight between two bots does not always end within the timeout
steps:
  - give: { player: red, item: iron_sword }
  - give: { player: blue, item: iron_sword }
  - red.brain: { use: fighter, skill: 0.8 }
  - blue.brain: { use: fighter, skill: 0.4 }
  - expect.chat: { player: red, matches: "/(red|blue)\\S* was slain by (red|blue)/", timeout: 60s }
```

## Run it

```bash
cd examples/vanilla-matrix
hopper test
hopper test --version 1.8.8
```

## What to expect

All tests pass on every version. Versions that need Java 8 or 17 run in Docker when you don't have that JDK.
