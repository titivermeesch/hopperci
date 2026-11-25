---
sidebar_position: 1
title: Examples
slug: /examples
---

# Examples

Each example is a small project in the `examples` folder of the Hopper repository, with its own `hopper.yml` and
tests. Copy the parts you need. The imported server example starts from your own server instead.

| Example | Shows |
|---|---|
| [Shop plugin](./shop-plugin.md) | A small Paper plugin with a coin balance, `/pay`, `/eco` and a `/shop` chest menu. |
| [Version matrix](./vanilla-matrix.md) | No plugin of its own: vanilla checks on five Paper versions from 1.8.8 to 1.21.4. |
| [Velocity network](./network.md) | A Velocity proxy in front of a lobby and an arena. |
| [BungeeCord network](./network-bungee.md) | The same network test as the Velocity example, behind BungeeCord. |
| [Shop on MySQL](./shop-mysql.md) | The shop plugin with its balances in a MySQL container. |
| [HUD and clock](./hud-probe.md) | A test plugin that shows boss bars, tab list headers, nametags, holograms, particles and sounds, and prints the time it sees. |
| [Isolation and retries](./isolation.md) | Three test files that show a fresh server per file and a retried test. |
| [Leaky plugin](./leaky-plugin.md) | A plugin that keeps every player who joins in a list and adds a listener per join. |
| [Imported server](./imported-server.md) | A survival server with eight plugins, imported with `hopper import`, with LuckPerms on a MySQL container. |
| [Bedrock players](./bedrock.md) | A Paper server with Geyser and Floodgate, a Java bot and a Bedrock bot, and a small plugin that sends a Bedrock form. |

To run one, build the CLI as described in [Getting started](../getting-started.md), then run `hopper test` in the
example's folder. The pages say which tests fail on purpose.
