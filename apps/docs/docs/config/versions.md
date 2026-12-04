---
sidebar_position: 3
title: Versions and platforms
---

# Versions and platforms

## The matrix

`server.platform` and `server.version` take lists. Hopper boots one server for each combination and runs every
test on it:

```yaml
server:
  platform: [paper, purpur, folia]
  version: ["1.20.6", "1.21.4", "latest"]
```

That is nine servers. Each one is a cell in the report. Override the matrix from
the command line without touching the file:

```bash
hopper test --version 1.21.4 --platform paper
hopper test --version 1.20.6 --version 1.21.4
```

`latest` means the newest stable version of that platform when Hopper resolves it. [hopper.lock](./lockfile.md)
then pins it, so `latest` stays the same version until you run `--update-lock`.

## Supported platforms

| Platform | Versions | Notes |
|---|---|---|
| Paper | 1.8.8 to 26.x | |
| Purpur | 1.14 to 26.x | Paper fork, same behaviour for tests |
| Folia | 1.19.4 and newer | Your plugin needs `folia-supported: true` in plugin.yml |
| Spigot | tested on 1.21.4 | Hopper builds the jar with BuildTools the first time (a few minutes) and caches it |

For Spigot, Hopper runs BuildTools with your local JDK and git, or in a `eclipse-temurin` JDK container, and keeps
the result in `~/.cache/hopper/spigot/`. Tick durations (MSPT) come from a Paper API, so Spigot runs report TPS and the
longest tick gap instead.

## Java versions

Hopper runs each server on the Java major version that Paper names as its minimum, mapping 16 to 17:

| Minecraft | Java |
|---|---|
| 1.8 to 1.16.5 | 8 |
| 1.17 to 1.20.4 | 17 |
| 1.20.5 to 1.21.x | 21 |
| 26.x | 25 |

Hopper uses a local JDK only when its major version matches. Otherwise it starts the server in the
`eclipse-temurin:<java>-jre` Docker image. Point Hopper at a JDK with `HOPPER_JAVA_<major>`, for example
`HOPPER_JAVA_8=/usr/lib/jvm/java-8-openjdk`.

For old servers on new JDKs Hopper adds `-DPaper.IgnoreJavaVersion=true`, and for versions before 1.17 it sets
`use-native-transport=false`.

## Bot protocol

The bots use Mineflayer, which speaks 1.8 to 26.1. For newer servers Hopper installs ViaVersion and ViaBackwards
and the bots join with the newest protocol they know.

## Old versions and bytecode

CraftBukkit 1.13 to 1.15 rewrites plugin bytecode with an old ASM library that can't read Java 17 class files.
If you test those versions, compile your plugin with `--release 8` or `--release 11`. Hopper recognises the
error and says so.

## Differences on old versions

| | 1.8 to 1.12 | 1.13 to 1.18 | 1.19+ |
|---|---|---|---|
| Item and block names | legacy (`grass`, `wool`, `gold_sword`) | modern | modern |
| Output of vanilla commands in `console` and `expect.console` | not captured | not captured | captured |
| `tick.freeze` / `tick.step` | no | no | 1.20.3+ |

- **Names.** Write modern ids in tests. Expectations accept the legacy name for common blocks and items
  (`grass_block` matches `grass`). For anything else, use the legacy name in tests that target 1.8 to 1.12.
- **Console output.** Before 1.19, Hopper captures what plugins send to the console sender, but not the output
  of vanilla commands. Check the effect instead: `expect.inventory` after `give`, `expect.block` after `setblock`.
- **Flat world.** The surface is at y = 4 on every version, and Hopper pins the spawn to 0, 4, 0.
- **Folia** has no tick control, so `tick.*` steps fail there with an error that says so.
