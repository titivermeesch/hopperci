---
slug: /
sidebar_position: 1
title: Hopper
---

# Hopper

Hopper runs end-to-end tests for Minecraft server plugins. It boots a real server with your
plugin, connects bot players, runs your scenarios and shows you what each player saw.

```yaml title="hopper/tests/buy-sword.yml"
name: player buys a diamond sword
players: [alice]
steps:
  - console: eco set alice 150
  - alice: /shop
  - expect.window: { player: alice, title: Shop, slot: 13, item: diamond_sword }
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: "Purchased Diamond Sword" }
  - expect.inventory: { player: alice, has: diamond_sword }
```

```text
$ hopper test
hopper  ExampleShop 1.0.0

  paper 1.21.4  booted in 12.6s
    ■ player buys a diamond sword                        1.1s
    ■ paying a negative amount is rejected               6.2s
      output of "balance bob_p4mg" is not containing "bob_p4mg has 50 coins."

  ■ 1 passed · 1 failed  21.0s
```

## Features

- Hopper tests on Minecraft 1.8.8 to 26.x and installs your dependency plugins. See [supported platforms](./config/versions.md#supported-platforms).
- Bots join over the network and play like real players. They run commands, click GUI slots, place and break blocks, fight and walk.
- You list the versions and platforms you support, and Hopper runs every test on each combination.
- Tests check server state from inside the server: inventories, blocks, permissions, Vault balances, placeholders, plugin files and Bukkit events.
- A stack trace from your plugin in the server log fails the test that caused it.
- You can give bots a brain for combat and minigame tests, either the built-in PvP fighter or your own module.
- Every run records TPS, tick times, CPU, memory and GC. Load tests add many bots and fail when a number crosses your limit.
- The test-writing agent explores your plugin on a live server from a short description, writes the tests and reports the bugs it finds.

## Where to start

- [Getting started](./getting-started.md): install the CLI and run your first test.
- [Writing YAML tests](./guides/yaml-tests.md): the test format.
- [Examples](./examples/index.md): small projects that show each feature, with their results.
- [Step reference](./reference/steps.md): every action and assertion.
- [Testing a whole server](./guides/whole-server.md): your plugins, configs, world and database together.
