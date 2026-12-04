---
sidebar_position: 3
title: Harness protocol
---

# Harness protocol

The harness listens on `HOPPER_HARNESS_HOST:HOPPER_HARNESS_PORT` (default `127.0.0.1:25580`). Each message is one
JSON object per line.

```json
→ {"id": 1, "op": "console", "args": {"command": "eco give alice 5"}}
← {"id": 1, "ok": true, "result": {"output": ["[Shop] alice now has 5 coins."], "success": true, "error": null}}
← {"push": "log", "data": {"level": "ERROR", "message": "...", "thrown": "java.lang.NullPointerException ...", "plugin": "ExampleShop", "tick": 812}}
```

Responses carry the request `id`. Pushes carry `push` instead: `ready` (server finished starting), `log` (WARN
and above) and `event` (subscribed events). The harness buffers log records from before the first client connects
and sends them when it connects.

## Operations

| op | args | result |
|---|---|---|
| `ping` | | server name, versions, Folia flag, tick, plugins with enabled state |
| `console` | `command` | `output` lines, `success`, `error` |
| `player` | `name` | state: location, health, food, game mode, op, inventory, armor, open window, effects, or `null` when offline |
| `permission` | `player`, `node` | `value`, `set` |
| `setPermission` | `player`, `node`, `value` | |
| `setOp` | `player`, `value` | |
| `block` | `location` | `type`, `data` |
| `setBlock` | `location`, `type` | |
| `fill` | `from`, `to`, `type` | `count` |
| `entities` | `location?`, `radius?`, `type?` | list |
| `teleport` | `player`, `location` | |
| `give` | `player`, `type`, `amount?`, `name?` | |
| `clearInventory` | `player` | |
| `reset` | `players?` | resets inventory, effects, game mode, health, op and harness permissions, teleports to spawn |
| `subscribe` | `events` | `subscribed`, `missing` |
| `unsubscribeAll` | | |
| `tick` | `action`, `count?` | `tick` |
| `currentTick` | | `tick` |
| `placeholder` | `player`, `text` | `text` |
| `balance` | `player` | `balance` |
| `scoreboard` | `player` | `title`, `lines` |
| `pluginInfo` | `name` | commands, permissions, dependencies |
| `readFile` | `path` | `content`, up to 1 MB, inside the server folder |

`docs/SPEC.md` in the repository holds the full contract with field formats.
