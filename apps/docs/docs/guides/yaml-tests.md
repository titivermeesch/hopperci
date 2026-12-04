---
sidebar_position: 1
title: YAML tests
---

# YAML tests

Put test files in the `tests:` folder from hopper.yml (default `hopper/tests`). Hopper runs every `.yml` and
`.yaml` file in it, including subfolders, in alphabetical order.

## One test per file

```yaml title="hopper/tests/pay.yml"
name: paying another player moves coins
players: [alice, bob]
steps:
  - console: eco set alice 30
  - console: eco set bob 0
  - alice: /pay bob 20
  - expect.chat: { player: alice, contains: "You paid bob 20 coins." }
  - expect.chat: { player: bob, contains: "alice paid you 20 coins." }
  - expect.console: { command: "balance bob", contains: "bob has 20 coins." }
```

## Several tests per file

```yaml title="hopper/tests/pay.yml"
tests:
  - name: paying another player moves coins
    players: [alice, bob]
    steps:
      - alice: /pay bob 20
      - expect.chat: { player: bob, contains: "paid you 20" }

  - name: paying a negative amount is rejected
    players: [alice, bob]
    steps:
      - alice: /pay bob -50
      - expect.chat: { player: alice, contains: "must be positive" }
```

## Shared setup and cleanup

In a file with `tests:`, put steps that every test in the file needs under `beforeEach` and `afterEach` at the top
of the file:

```yaml title="hopper/tests/pay.yml"
beforeEach:
  - console: eco set alice 100
  - console: eco set bob 0
afterEach:
  - console: eco reset

tests:
  - name: paying another player moves coins
    players: [alice, bob]
    steps:
      - alice: /pay bob 20
      - expect.console: { command: "balance bob", contains: "bob has 20 coins." }

  - name: paying more than you have is rejected
    players: [alice, bob]
    steps:
      - alice: /pay bob 500
      - expect.chat: { player: alice, contains: "not enough coins" }
```

`beforeEach` runs after the players have joined and before the test's own steps. `afterEach` runs after them,
and it also runs when the test or `beforeEach` failed, so you can use it to clean up plugin data. If `afterEach`
fails, the test fails. When both the test and `afterEach` fail, the report shows the test's error.

A player named in `beforeEach` or `afterEach` must be in the `players` of every test in the file. Both steps
show up in the report with the test's own steps.

`beforeAll` and `afterAll` run once per file instead of around each test. `beforeAll` runs before the first test
in the file and `afterAll` after the last one:

```yaml title="hopper/tests/arena.yml"
beforeAll:
  - console: arena create test_arena
afterAll:
  - console: arena delete test_arena

tests:
  - name: joining the arena teleports you there
    players: [alice]
    steps:
      - alice: /arena join test_arena
      - expect.chat: { player: alice, contains: "Welcome to test_arena" }
```

No players are online while they run, so they only take server steps such as `console`, `setBlock` and
`expect.block`. If `beforeAll` fails, Hopper skips every test in the file and reports why. `afterAll` still runs,
so it can undo a partial setup. A hook shows up in the results only when it fails, and then it fails the run.
With `isolation: file`, `beforeAll` runs on the fresh server folder of its file.

## Test fields

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | Shown in reports. Describe the behaviour: "paying a negative amount is rejected". |
| `players` | no | Bots that join before step 1. Names are 3 to 16 letters, digits or `_`. |
| `op` | no | Players made operator before step 1. |
| `permissions` | no | Permission nodes per player, granted before step 1: `{ alice: [shop.buy, shop.sell] }`. |
| `events` | no | More event classes to record from the start of the test. Hopper already records every class named in an `expect.event` or `subscribe` step. |
| `timeout` | no | Default wait for `expect.*` steps in this test, e.g. `10s`. |
| `uniqueNames` | no | `false` turns off the name suffix for this test. See [Players](./players.md#unique-names). |
| `steps` | yes | The list of steps. |

## Steps

Each step is a mapping with one key. The key says what to do:

```yaml
steps:
  - console: time set day              # server console command
  - alice: /spawn                      # alice runs a command
  - alice: hello everyone              # alice chats
  - alice.click: { slot: 13 }          # alice clicks slot 13 in the open window
  - alice.closeWindow                  # a step without arguments can be bare
  - wait: 20t                          # 20 ticks
  - expect.chat: { player: alice, contains: "Welcome" }
```

There are three kinds of step:

- **Player actions** start with a player name from `players`: `alice: /cmd`, `alice.click`, `alice.place`,
  `alice.goto` and more.
- **Server steps** act on the server: `console`, `give`, `setBlock`, `teleport`, `tick.freeze` and more.
- **Expectations** start with `expect.` and check something. They wait and retry until the check passes or the
  timeout runs out.

The [step reference](../reference/steps.md) lists every step with its arguments.

## How a test runs

1. Hopper resets server-side player state from the previous test and disconnects its bots.
2. The players in `players` join, in order. Hopper applies `op` and `permissions`.
3. The file's `beforeEach` steps run, then the test's steps, one by one. The first failing step stops the test.
4. The file's `afterEach` steps run, also when the test failed.

The file's `beforeAll` runs before the first of these, and its `afterAll` after the last test of the file.
5. If your plugin logged an error with a stack trace during the test, the test fails even when every step
   passed.

All tests in a run share one server per version. Hopper resets the players, not your plugin's data, so set the
state a test needs at its start, for example `console: eco set alice 100`, instead of relying on an earlier test.
`beforeEach` saves you from repeating that in every test of a file, and `beforeAll` sets up what the whole file
shares.

## Coordinates

Write locations as `[x, y, z]` or `{ x, y, z, world }`. The default world is superflat with its surface at y = 4 on
every version, so the same coordinates work across the matrix. Bots spawn at 0, 4, 0.
