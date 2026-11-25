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
3. Steps run one by one. The first failing step stops the test.
4. If your plugin logged an error with a stack trace during the test, the test fails even when every step
   passed.

All tests in a run share one server per version. Hopper resets the players, not your plugin's data, so set the
state a test needs at its start, for example `console: eco set alice 100`, instead of relying on an earlier test.

## Coordinates

Write locations as `[x, y, z]` or `{ x, y, z, world }`. The default world is superflat with its surface at y = 4 on
every version, so the same coordinates work across the matrix. Bots spawn at 0, 4, 0.
