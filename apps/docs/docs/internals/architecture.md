---
sidebar_position: 1
title: Architecture
---

# Architecture

```text
hopper test
 ├─ prepare   (network)     resolve hopper.yml, download servers and plugins, check hopper.lock,
 │                          patch the server jar, write one server folder per cell
 └─ execute   (no network)  per cell: start the server, connect to the harness, run each test with bots,
                            write result.json
```

## Repository

| Path | What |
|---|---|
| `harness/` | Java plugin injected into every test server. Talks JSON over a local socket. |
| `packages/core` | Config, downloads, lockfile, server process, harness client, bots, step interpreter, runner. |
| `packages/cli` | The `hopper` command. |
| `packages/agent` | The test-writing agent, on the Claude API. |
| `apps/docs` | This site. |
| `docker/runner.Dockerfile` | Sandbox image: JDK 8, 11, 17, 21, 25, Node and the CLI. |
| `action/` | GitHub Action. |
| `examples/` | Sample projects used to test Hopper itself. |

## The harness

Hopper puts `HopperHarness.jar` in the plugins folder of every server. It opens a TCP socket on 127.0.0.1 and answers
newline-delimited JSON requests: run a console command and capture its output, read a player's inventory, read or
set blocks, subscribe to events, step the game clock, read files. It pushes log records with stack traces and
subscribed events as they happen. It runs every operation on the right thread, including Folia's region
threads. See [Harness protocol](./harness-protocol.md).

## Bots

Bots are Mineflayer clients in the Hopper process. Each records what it receives (chat, titles, windows, kicks)
into the test's timeline, so expectations can look back to the last action. When a server runs a newer protocol
than Mineflayer supports, Hopper installs ViaVersion and ViaBackwards and the bots join with the newest protocol
they know.

