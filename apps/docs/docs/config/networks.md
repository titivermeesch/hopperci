---
sidebar_position: 6
title: Proxy networks
---

# Proxy networks

Test a plugin across a proxy network: Velocity or BungeeCord in front of several backend servers. Bots join through the
proxy, switch servers like players do, and steps target the backend you name.

```yaml title="hopper.yml"
server:
  platform: paper
  version: "1.21.4"
network:
  proxy: { platform: velocity, version: latest }
  servers:
    lobby: {}
    arena: { plugins: [modrinth:worldedit] }
  default: lobby
```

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

## Config

| Field | Meaning |
|---|---|
| `network.proxy` | `platform: velocity` or `bungeecord`, `version`, its own `plugins` and `files` (for proxy plugins), and `from`, an existing proxy folder |
| `network.servers.<name>` | a backend. `plugin` (default `true`) installs your plugin there. `plugins`, `files` and `properties` apply to that backend only. `from` is an existing server folder to start from |
| `network.default` | where players land, and the backend for server steps without `@name` |

`server.platform` and `server.version` apply to every backend, so the [version matrix](./versions.md) still works:
each cell boots a whole network.

| Proxy | `version` | Forwarding |
|---|---|---|
| Velocity | `latest` or a Velocity version | modern forwarding with a generated secret (legacy for Spigot and pre-1.13 backends) |
| BungeeCord | `latest` or a SpigotMC Jenkins build number, e.g. `2111` | BungeeCord forwarding (`bungeecord: true` on the backends) |

```yaml
network:
  proxy: { platform: bungeecord, version: latest }
  servers: { lobby: {}, arena: {} }
  default: lobby
```

BungeeCord works with backends from 1.8.8 on. Waterfall reached end of life and can no longer download its own
command modules, so Hopper does not support it.

## Importing a network

`hopper import` copies a running network: the proxy, every backend, their plugins, configs and worlds. Point it at
the folder that holds them:

```bash
hopper import /srv/network        # contains velocity/ (or bungee/), lobby/, arena/
```

Hopper finds the proxy folder by its `velocity.toml`, or a BungeeCord `config.yml` with `listeners:`, reads the
server list from it and matches each server to a folder next to it: by name (`lobby`, `backend-lobby`, also a
`data/` or `server/` folder inside), or by the `server-port` in its `server.properties`. Name servers on other machines one
by one:

```bash
hopper import --proxy admin@proxy.example.net:/srv/velocity \
  --server lobby=admin@proxy.example.net:/srv/lobby \
  --server arena=admin@games.example.net:/srv/arena
```

It writes the copies to `./server/proxy` and `./server/<name>`, and a hopper.yml like this:

```yaml title="hopper.yml (written by hopper import)"
server:
  platform: paper
  version: "1.21.4"
  memory: 2G
network:
  proxy: {platform: velocity, version: "4.3.1", from: ./server/proxy}
  servers:
    lobby: {from: ./server/lobby}
    arena: {from: ./server/arena}
  default: lobby
failOnPluginErrors: all
tests: hopper/tests
```

Hopper runs one server version per network. When the backends run different versions, the import says so and
picks the default server's. List more versions under `server.version` to run the network on each.

The starter tests in `hopper/tests/network.yml` check that a player lands on the default server, that `/server
<name>` moves them to every other one, and that `/plugins` on each backend lists its imported plugins.

Hopper keeps the proxy's plugins and configs and its server names and `try` (or `priorities`) order, and
overrides what a test network needs: the listener address, `online-mode`, the forwarding mode and secret, and the
backend addresses. It drops forced hosts. On the backends it writes its own forwarding settings into
`spigot.yml` and `config/paper-global.yml` and keeps the rest of those files. The copy rules are the same as for
[`server.from`](../guides/whole-server.md#what-hopper-copies). Proxy logs, jars, `forwarding.secret` and
BungeeCord's `modules/` stay behind.

The import also warns about login and anti-bot plugins on the proxy (LibreLogin, nLogin, JPremium, Sonar,
EpicGuard, BotSentry). Leave them out with `server.exclude`, which applies to the proxy too.

## Targeting a backend

Add `@<server>` to any server step or expectation: `console@arena`, `setBlock@arena`, `expect.block@lobby`,
`expect.console@arena`. Steps about a player (`give`, `teleport`, `op`, `expect.inventory`, `expect.player`)
without a suffix go to the backend that player is on. Player actions always go through the player's own
connection.

`expect.server: { player, is }` checks which backend a player is connected to.

## Reports

Each backend and the proxy get their own log and performance numbers. `result.json` lists them under
`cells[].servers`.

