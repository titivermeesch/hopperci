---
sidebar_position: 4
title: Velocity network
---

# Velocity network

A Velocity proxy in front of a lobby and an arena. A bot joins through the proxy and moves between servers.

The project is in the `examples/network` folder of the Hopper repository.

## What it shows

- `network:` with a proxy and two backends
- `/server arena` through the proxy
- `expect.server` and steps with `@arena` / `@lobby`

## Config

```yaml title="hopper.yml"
name: network
server:
  platform: paper
  version: "1.21.4"
network:
  proxy: { platform: velocity, version: latest }
  servers:
    lobby: {}
    arena: {}
  default: lobby
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/switch.yml"
name: a player moves from the lobby to the arena
players: [alice]
steps:
  - expect.server: { player: alice, is: lobby }
  - alice: /server arena
  - expect.server: { player: alice, is: arena }
  - give: { player: alice, item: diamond, amount: 2 }
  - expect.inventory: { player: alice, has: diamond, count: 2 }
  - setBlock@arena: { at: [3, 4, 3], type: gold_block }
  - expect.block@arena: { at: [3, 4, 3], is: gold_block }
  - expect.block@lobby: { at: [3, 4, 3], is: air }
```

## Run it

```bash
cd examples/network
hopper test
```

## What to expect

The test passes: the bot lands on the lobby, moves to the arena and gets items there.
