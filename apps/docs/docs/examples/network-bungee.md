---
sidebar_position: 5
title: BungeeCord network
---

# BungeeCord network

The same network test as the Velocity example, behind BungeeCord.

The project is in the `examples/network-bungee` folder of the Hopper repository.

## What it shows

- `proxy: { platform: bungeecord }`
- The same test file as the Velocity example

## Config

```yaml title="hopper.yml"
name: network-bungee
server:
  platform: paper
  version: "1.21.4"
network:
  proxy: { platform: bungeecord, version: latest }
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
cd examples/network-bungee
hopper test
hopper test --version 1.8.8
```

## What to expect

The test passes on Paper 1.21.4 and 1.8.8 backends.
