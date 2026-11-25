---
sidebar_position: 2
title: Shop plugin
---

# Shop plugin

A small Paper plugin with a coin balance, `/pay`, `/eco` and a `/shop` chest menu. It has two bugs on purpose, and its tests catch them.

The project is in the `examples/shop-plugin` folder of the Hopper repository.

## What it shows

- Menu tests: open `/shop`, check slot 13, click it, check chat and inventory
- An event check (`ShopPurchaseEvent`)
- A TypeScript test
- A 30-bot load test with limits
- A soak test, a restart and an upgrade from version 0.9
- The version matrix (1.20.6 and 1.21.4)

## Config

```yaml title="hopper.yml"
name: ExampleShop
server:
  platform: paper
  version: ["1.20.6", "1.21.4"]
  properties:
    difficulty: peaceful
  world: flat
plugin: build/libs/ExampleShop.jar
build: gradle shadowJar
tests: hopper/tests
timeout: 5s
failOnPluginErrors: true
```

## A test

```yaml title="hopper/tests/buy-sword.yml"
name: player buys a diamond sword
players: [alice]
steps:
  - console: eco set alice 100
  - alice: /shop
  - expect.window: { player: alice, title: Shop, slot: 13, item: diamond_sword }
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: "Purchased Diamond Sword for 100 coins." }
  - expect.inventory: { player: alice, has: diamond_sword, count: 1 }
  - alice.closeWindow
  - alice: /balance
  - expect.chat: { player: alice, contains: "Balance: 0 coins." }
```

## Run it

```bash
cd examples/shop-plugin
gradle shadowJar
hopper test --no-build
hopper fuzz
```

## What to expect

Two tests fail on purpose: `/pay` accepts a negative amount, and `/balance` on an offline player throws. Everything else passes. `hopper fuzz` in the same folder finds both bugs plus a third one (`/eco give <player> -1`) without any written test.
