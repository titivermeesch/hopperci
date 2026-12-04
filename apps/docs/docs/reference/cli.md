---
sidebar_position: 2
title: CLI
---

# CLI

```bash
npm install -g hopperci
```

## `hopper doctor`

```bash
hopper doctor
```

Checks what Hopper needs on this machine and says what happens without it. Hopper needs a writable cache, and
Docker or a local JDK. `doctor` exits 1 when one of those is missing. Everything else has a fallback: a missing JDK runs that
server version in a container, and without Xvfb, Mesa, ffmpeg or a [`hopper camera login`](../guides/screenshots-and-video.md), screenshots use the
built-in renderer and video is off. It also reports the Anthropic key (for `generate` and `triage`) and whether
the download sites are reachable.

## `hopper init`

```bash
hopper init [dir]
```

Writes `hopper.yml` and `hopper/tests/smoke.yml`, detecting Gradle or Maven and your first command. Adds
`.hopper/` to `.gitignore`. Does nothing when hopper.yml exists.

## `hopper test`

```bash
hopper test [dir] [options]
```

Builds the plugin, prepares servers, runs every test and prints the result. Exit code 0 when all tests pass, 1
when a test failed, 2 on a config or build error.

| Option | Meaning |
|---|---|
| `-c, --config <file>` | Use another config file than `hopper.yml`. |
| `--version <v>` | Override `server.version`. Repeat for several. |
| `--platform <p>` | Override `server.platform`. Repeat for several. |
| `--filter <text>` | Run only tests whose name or file contains the text. |
| `--tests <folder>` | Read tests from this folder instead of `tests:` in hopper.yml. |
| `--local` | Run servers with a local JDK. |
| `--docker` | Run servers in Docker. |
| `--sandbox` | Run servers in Docker on an internal network, read-only, with resource limits. |
| `--no-build` | Skip the `build:` command. |
| `--update-lock` | Resolve servers and plugins again and rewrite hopper.lock. |
| `--screenshots <mode>` | `failures`, `steps` or `off` for this run, overriding `screenshots:` in hopper.yml. See [Screenshots and video](../guides/screenshots-and-video.md). |
| `--video <mode>` | `failures`, `all` or `off` for this run, overriding `video:` in hopper.yml. Needs a camera account. |
| `--keep-servers` | Keep the server folders of this run for debugging. |
| `--verbose` | Print server output. |
| `--json` | Print the [result](./results.md) as JSON, nothing else. |
| `--reporter junit[:file]` | Write JUnit XML. `html[:file]` writes the HTML report. Repeat for both. See [Reports and CI](../guides/reports-and-ci.md). |
| `--watch` | Keep the server running and rerun tests on changes. See [Watch mode](../guides/watch-mode.md). |
| `--all-cells` | With `--watch`: keep every server of the matrix running. |
| `--build-on-change` | With `--watch`: run `build:` when source files change. |
| `--reload` | With `--watch`: reload the plugin instead of restarting the server. |

Without `--local` or `--docker`, Hopper uses a local JDK when its major version matches the server's and Docker
otherwise.

Results go to `.hopper/runs/<id>/`: `result.json`, `prepared.json`, and per server `cells/<key>/server.log`,
screenshots and videos. Hopper deletes the copied server folders after the run (`--keep-servers` keeps them) and
keeps the newest 20 runs. Set `HOPPER_KEEP_RUNS` to change that.

## `hopper import`

```bash
hopper import <folder | user@host:/path> [--out ./server] [--name <name>] [--dir <project>]
hopper import --proxy <src> --server <name>=<src> [--server <name>=<src> ...]
```

Copies an existing server, or a proxy with its servers, into `--out` (default `./server`) and writes `hopper.yml`
with [`server.from`](../guides/whole-server.md#serverfrom) and starter tests in `hopper/tests/`. A source is a
local folder or `user@host:/path`, which Hopper fetches over SSH with rsync (or scp when rsync is missing). It detects the
platform and version, and warns about files with secrets (paths only), database settings and plugins that stop
bots. A folder with a proxy and its servers next to it imports as a network. See
[Importing a network](../config/networks.md#importing-a-network). Does nothing when hopper.yml exists or `--out`
is not empty.

## `hopper report`

```bash
hopper report [runDir] [--format html|junit] [--out <file>]
```

Renders a report for a finished run. Without a run folder it takes the newest run in `.hopper/runs`. The default
format is HTML, written to `<runDir>/report.html`.

## `hopper record`

```bash
hopper record [name] [--op] [--player <name>] [--version <v>] [--no-replay] [--no-build] [--force]
```

Boots a test server, records what you do on it with your own client and writes `hopper/tests/<name>.yml` with
suggested expectations. In game, `/hopper expect block|inventory|here|chat|gui` adds a check at that point
and `/hopper stop` ends the recording. See [Recording tests](../guides/recording-tests.md#checks-while-you-play).

## `hopper fuzz`

```bash
hopper fuzz [dir] [--commands a,b] [--exclude c] [--rounds n] [--as op] [--invariant "<command> => /regex/"]
```

Sends unusual arguments to your plugin's commands without a test file and reports stack traces, kicks, stalls,
missing permission checks, accepted negative amounts and broken invariants. It takes every `hopper test` option too. See [Fuzzing](../guides/fuzzing.md).

## `hopper camera`

```bash
hopper camera login
hopper camera status
hopper camera logout
```

`login` signs in the Minecraft account that takes in-game screenshots and video. `status` shows which account
Hopper uses, and `logout` removes it. See [Screenshots and video](../guides/screenshots-and-video.md).

## `hopper generate`

```bash
hopper generate "<goal>" [--dir <path>] [--model <id>]
```

Runs the [test-writing agent](../agent.md). Needs `ANTHROPIC_API_KEY`.

## `hopper triage`

```bash
hopper triage [runDir] [--test <name>] [--cell <key>] [--no-rerun] [--project <dir>] [--model <id>]
```

Asks the agent why a test failed. Without arguments it takes the newest run in `.hopper/runs` and its first failed
test. See [Explaining a failure](../agent.md#explaining-a-failure). Needs `ANTHROPIC_API_KEY`.

## `hopper telemetry`

```bash
hopper telemetry [status | on | off | test]
```

The CLI sends two things so we can fix bugs and see which features people use:

- **Crash reports**, when Hopper itself hits a bug: the error message, Hopper's stack trace, the command name and
  the Hopper, Node.js and OS versions. Hopper replaces file paths, URLs, SSH addresses, IP addresses and email
  addresses in the message first. Errors Hopper explains to you, config mistakes and network failures stay on
  your machine.
- **Usage counts**, one record per command: the command, whether it passed, how long it took, a random install ID,
  and for `hopper test` the number of tests, server versions and results, and which features the run used
  (platforms, proxy type, services, load or soak tests, fuzzing, reporters, screenshot settings).

Neither contains your plugin's code or errors, names of plugins, servers or players, test files, configs, server
logs or results beyond the counts above.

The first run prints a line about it. `hopper telemetry off`, `HOPPER_NO_TELEMETRY=1` or `DO_NOT_TRACK=1` turns
both off. `status` shows the setting and `test` sends one test crash report. `hopper doctor` shows the setting too.

## Environment variables

| Variable | Meaning |
|---|---|
| `HOPPER_CACHE` | Download cache. Default `~/.cache/hopper`. |
| `HOPPER_JAVA_<major>` | JDK home or java binary for that major version, e.g. `HOPPER_JAVA_17`. |
| `ANTHROPIC_API_KEY` | For `hopper generate`. |
| `HOPPER_AGENT_MODEL` | Model for `hopper generate`. |
| `HOPPER_NO_TELEMETRY` | `1` turns off crash reports and usage counts. `DO_NOT_TRACK=1` does the same. |
| `HOPPER_KEEP_RUNS` | How many runs to keep in `.hopper/runs`. Default 20. |
| `HOPPER_CAMERA_SIZE` | Screen size of the in-game camera, e.g. `1920x1080`. Default `1280x720`. |
| `HOPPER_CAMERA_FPS`, `HOPPER_CAMERA_CRF` | Frame rate (default 15) and x264 quality (default 30, lower is better) of camera videos. |
| `HOPPER_STEP_PAUSE_MS` | Wait this long after every step, so a recorded video runs at watching speed. Default 0. |
