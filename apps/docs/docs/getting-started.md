---
sidebar_position: 2
title: Getting started
---

# Getting started

## Requirements

- Linux. Hopper is only tested on Linux for now. WSL2 on Windows runs Linux, so it is the closest match. macOS and native Windows may work
  with local JDKs, but running servers in Docker and `--sandbox` don't work there yet.
- Node.js 20 or newer.
- Docker, or the JDKs your server versions need. Hopper starts each server on the exact Java major version Paper
  asks for: 8 for 1.8 to 1.16, 17 for 1.17 to 1.20.4, 21 for 1.20.5 to 1.21, 25 for 26.x. When that JDK is not
  installed, Hopper runs the server in an `eclipse-temurin` container instead.
- Your plugin as a jar, or a build command that produces one.

## Install

```bash
npm install -g hopperci
hopper --version
```

You can also run it without installing: `npx hopperci test`.

## Create the config

Run `hopper init` in your plugin's project folder:

```bash
cd my-plugin
hopper init
```

It writes two files:

```yaml title="hopper.yml"
server:
  platform: paper
  version: "1.21.4"
plugin: build/libs/*.jar
build: ./gradlew build -q
plugins: []
tests: hopper/tests
```

```yaml title="hopper/tests/smoke.yml"
name: plugin loads and /myplugin answers
players: [alice]
op: [alice]
steps:
  - alice: /myplugin
  - expect.chat: { player: alice, matches: "/.+/" }
```

`hopper init` reads your build tool (Gradle or Maven) and the first command in your `plugin.yml`. Check both
files and adjust the jar path if your build puts it elsewhere. It also adds `.hopper/` to `.gitignore`.

## Run the tests

```bash
hopper test
```

Hopper:

1. runs `build:` from hopper.yml (skip it with `--no-build`),
2. downloads the server jar and dependency plugins, and writes `hopper.lock`,
3. boots the server with your plugin and the Hopper harness plugin,
4. runs every test file in `hopper/tests` with bot players,
5. prints the result and writes `.hopper/runs/<id>/result.json`.

The first run downloads around 50 MB per server version. Later runs reuse the cache in `~/.cache/hopper`.

## Read a failure

```text
    ■ paying a negative amount is rejected               6.2s
      output of "balance bob_p4mg" is not containing "bob_p4mg has 50 coins."
```

The red square marks a failed test. The line below names the step that failed and what Hopper saw instead.
`bob_p4mg` is the bot `bob` from the test file with a random suffix. See [Players](./guides/players.md#unique-names).

Open `.hopper/runs/<id>/result.json` for details. It holds every step, every chat line each bot
received, every window it opened and every error the server logged. The server log sits next to it in
`cells/<platform-version>/server.log`.

## Next steps

- Write more tests: [YAML tests](./guides/yaml-tests.md).
- Test several versions: [Versions and platforms](./config/versions.md).
- Let the agent write tests: [Test-writing agent](./agent.md).
