---
sidebar_position: 1
title: hopper.yml
---

# hopper.yml

Hopper reads `hopper.yml` from the folder you run it in (or the folder you pass: `hopper test path/to/plugin`).
Every path in it is relative to that folder and must stay inside it.

```yaml title="hopper.yml"
name: MyShop
server:
  platform: [paper, purpur]
  version: ["1.20.6", "1.21.4", "latest"]
  memory: 2G
  properties:
    difficulty: easy
    spawn-monsters: true
  world: flat
plugin: build/libs/MyShop-*.jar
build: ./gradlew shadowJar
plugins:
  - modrinth:luckperms
  - hangar:EssentialsX/Essentials
files:
  plugins/MyShop/config.yml: ./hopper/config.yml
  plugins/MyShop/messages.yml:
    prefix: "[Shop] "
tests: hopper/tests
timeout: 5s
failOnPluginErrors: true
failOnWatchdog: true
uniqueNames: true
ignoreLogs: ["Could not check for updates"]
```

## Fields

| Field | Default | Meaning |
|---|---|---|
| `name` | folder name | Project name in reports. |
| `server.platform` | `paper` | `paper`, `purpur`, `folia`, `spigot` or `custom`, or a list. |
| `server.version` | `latest` | A Minecraft version, `latest`, or a list. See [Versions](./versions.md). |
| `server.memory` | `2G` | Maximum heap (`-Xmx`). |
| `server.properties` | | Merged into `server.properties`, after Hopper's defaults. |
| `server.world` | `flat` | `flat`, `void`, `normal`, or a path to a world folder to copy in. With `server.from`, the copied worlds. |
| `server.from` | | An existing server folder to start every server from. See [Testing a whole server](../guides/whole-server.md#serverfrom). |
| `server.exclude` | `[]` | Globs for paths in `server.from` to leave out. |
| `server.keepPlayerData` | `false` | Copy `playerdata/`, `stats/` and `advancements/` from `server.from`. |
| `server.worldArea` | | `{ center: [x, z], radius }`, or one per `overworld`, `nether`, `end`: copy only those region files. |
| `server.jar` | | A server jar for `platform: custom`, or `from` for the jar in `server.from`. |
| `plugin` | | Your plugin jar. One `*` wildcard in the file name is allowed, and the newest match wins. Leave it out to test only the server and dependencies. |
| `build` | | Shell command run before tests. `hopper test --no-build` skips it. |
| `plugins` | `[]` | Dependency plugins. See [Dependencies](./dependencies.md). |
| `files` | `{}` | Files to put in the server folder before it starts. |
| `tests` | `hopper/tests` | Folder with test files. |
| `timeout` | `5s` | Default wait for `expect.*` steps. |
| `failOnPluginErrors` | `true`, or `all` without `plugin:` | `true` fails a test when your plugin logs an error with a stack trace. `all` fails it when any plugin or the server does. `false` never fails it. |
| `failOnWatchdog` | `true` | Fail the running test when Paper's watchdog reports a stalled main thread. |
| `uniqueNames` | `true` | Give bots a random suffix per test. See [Players](../guides/players.md#unique-names). |
| `ignoreLogs` | `[]` | Regular expressions for log lines that never fail a test. Hopper always ignores Paper's "Error while parsing version" from its update check. |
| `isolation` | `run` | `file` boots a fresh server folder for each test file. See [Isolation and retries](../guides/isolation-and-retries.md). |
| `retries` | `0` | Rerun a failed test up to this many times (0 to 5). |
| `screenshots` | `failures` | `off` turns off pictures of failing steps. |
| `clock` | real time | Start time of the wall clock plugins see, e.g. `"2030-01-02T03:04:05Z"`. See [Time control](../guides/time-control.md). |
| `services` | `{}` | Databases and other containers. See [Databases and services](./services.md). |
| `network` | | A Velocity or BungeeCord proxy with several backends. See [Proxy networks](./networks.md). |
| `compat` | | Run the tests again next to other plugins, one set per matrix column. See [Compatibility suites](../guides/compatibility-suites.md). |

## `files`

Each key is a path inside the server folder. The value is either a local file or folder to copy, or inline YAML
that Hopper writes out (as JSON when the target ends in `.json`):

```yaml
files:
  plugins/MyShop/config.yml: ./hopper/test-config.yml   # copy a file
  plugins/MyShop/shops: ./hopper/shops                   # copy a folder
  plugins/MyShop/settings.yml:                           # write inline YAML
    cooldown-seconds: 1
    debug: true
```

Use this to shorten timers, turn on debug output, or point your plugin at SQLite instead of MySQL.

## Server defaults

Hopper writes these `server.properties` values. Override any of them under `server.properties`:

| Property | Value | Why |
|---|---|---|
| `online-mode` | `false` | bots log in without Mojang accounts |
| `white-list` | `false` | |
| `difficulty` | `peaceful` | no mobs attacking bots |
| `spawn-monsters`, `spawn-animals`, `spawn-npcs` | `false` | no mobs, animals or villagers in the way |
| `spawn-protection` | `0` | bots can build at spawn |
| `view-distance`, `simulation-distance` | `4` | faster boot |
| `generate-structures` | `false` | |
| `level-seed` | `hopper` | same world every run |
| `allow-flight` | `true` | no kicks when pathfinding jumps |
| `server-ip` | `127.0.0.1` | nothing listens on public interfaces |

Hopper also sets `connection-throttle: -1` in bukkit.yml so several bots can join in the same second.
