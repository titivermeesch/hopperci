---
sidebar_position: 9
title: Troubleshooting
---

# Troubleshooting

Start with the server log: `.hopper/runs/<id>/cells/<platform-version>/server.log`, or **Server log** on the run
page. `hopper test --verbose` prints it live.

## Plugin did not enable

```text
server error: MyPlugin did not enable.
```

Hopper stops a server when any plugin fails to load. It explains the causes it recognises:

| Message | Fix |
|---|---|
| `class files target Java 17 ... CraftBukkit 1.13-1.15 rewrites plugin bytecode` | Compile with `--release 8` or `11` for those versions, or drop them from the matrix. |
| `compiled for a newer Java than the server runs on` | Lower your Java target, or test newer versions only. |
| `is not marked as Folia-compatible` | Add `folia-supported: true` to plugin.yml once your plugin uses Folia's schedulers, or remove `folia`. |
| `Missing dependency plugins: [Vault]` | Add the plugin under `plugins:`; see [Dependencies](./config/dependencies.md). |

For anything else, search the server log for your plugin's name.

## A bot can't join

```text
alice was kicked while joining: You are not whitelisted on this server!
```

A file under `files:` or a plugin turned on a whitelist or a join check. Set `white-list: false` under
`server.properties`, or configure the plugin to let the bots in.

`could not join within 30s` on a server that booted means the bot and server protocols don't match and
ViaVersion is missing or failed to load. Check the log for ViaVersion errors.

## Expectation timed out but the message is there

- Hopper strips color codes and formatting but not Unicode look-alikes: `contains` is literal.
- `expect.chat` only sees messages since the last action step. A message sent on join comes before your first
  action: check it right after `players` join, before any other action, or use `expect.chat` as the first step.
- The bot name has a suffix. Write `alice` in YAML and Hopper rewrites it; in TypeScript use `alice.name`.

## Tests pass alone but fail together

Tests share a server per version. Your plugin's own data (files, databases, caches) persists between tests.
Set the state each test needs at its start, for example `console: eco set alice 100`, or reset it through a
console command your plugin offers.

## The watchdog failed my test

Paper reported that the main thread hung for 10 seconds or more. The stack trace in the report shows where. Move
blocking I/O off the main thread. On slow CI runners, also check you're not testing with debug logging that
writes on every tick.

## Downloads fail

- `spigot:<id> is a premium resource` or `hosted externally`: download it yourself and use a local path.
- `checksum differs from hopper.lock`: the upstream jar changed. Run `hopper test --update-lock` if you trust it.
- A plugin site is unreachable from your network: download the jar yourself and use a local path under
  `plugins:`.

## Docker

`Java 8 is not installed and Docker is not available`: install the JDK or Docker. On Linux, add your user to the
`docker` group. Hopper runs containers with your user id so files in `.hopper/` stay yours.
