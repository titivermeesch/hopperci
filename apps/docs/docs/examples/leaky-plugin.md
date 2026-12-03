---
sidebar_position: 9
title: Leaky plugin
---

# Leaky plugin

A plugin that keeps every player who joins in a list and adds a listener per join. Its soak test catches both leaks.

The project is in the `examples/leaky-plugin` folder of the Hopper repository.

## What it shows

- A `soak:` test with 60 join and leave cycles
- Limits on leaked players, listener growth and heap growth

## Config

```yaml title="hopper.yml"
name: LeakyPlugin
server:
  platform: paper
  version: "1.21.4"
plugin: build/libs/LeakyPlugin.jar
build: gradle shadowJar
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/soak.yml"
name: players joining and leaving do not leak
soak:
  cycles: 60
  each: join-leave
limits:
  heapGrowthMb: 64
  leakedPlayers: 0
  listenersGrowth: 0
  pluginErrors: 0
```

## Run it

```bash
cd examples/leaky-plugin
gradle shadowJar
hopper test --no-build
```

## What to expect

The soak test fails on purpose: 60 players stay in memory and 60 listeners pile up.
