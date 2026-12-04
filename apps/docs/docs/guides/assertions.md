---
sidebar_position: 3
title: Assertions
---

# Assertions

Every `expect.*` step polls until its check passes or its timeout runs out. The default timeout is 5 seconds.
Change it per project (`timeout:` in hopper.yml), per test (`timeout:` on the test) or per step:

```yaml
- expect.chat: { player: alice, contains: "Teleported", timeout: 10s }
```

Expectations wait, so most tests need no `wait` steps. Write the action, then the expectation.

## What "since" means

Hopper checks chat, titles, action bar messages, logs and events against what happened **since the last action
step started**. In this test the second `expect.chat` only looks at messages that arrived after `/balance`:

```yaml
- alice: /pay bob 20
- expect.chat: { player: alice, contains: "You paid bob" }
- alice: /balance
- expect.chat: { player: alice, contains: "10 coins" }
```

Several expectations in a row share the same starting point, so you can check three messages from one command.

State checks (`inventory`, `block`, `player`, `balance`, `file` and others) read the current state each time they
poll.

## Matching text

Text expectations take one of:

| Key | Passes when |
|---|---|
| `contains` | the text contains the value, ignoring case |
| `equals` | the text equals the value, ignoring surrounding spaces |
| `matches` | the text matches a regular expression: `"/^You paid \\w+ 20/i"` or a bare pattern |

Hopper strips color codes and formatting before matching, so `§aPurchased!` matches `contains: Purchased`.

## Negative checks

Add `not: true` to assert that something does **not** happen. Hopper watches for `within` (default 1 second) and
fails if the check passes at any point:

```yaml
- alice: /fly
- expect.chat: { player: alice, contains: "Flight enabled", not: true, within: 2s }
- expect.noChat: { player: alice, contains: "error" }   # shorthand for chat + not
```

## When an assertion fails

The report shows the step, the reason and what Hopper last saw:

```text
expect.inventory alice has 1 diamond_sword
  alice has 0 diamond_sword, expected 1
  actual: ["64x dirt", "1x bread"]
```

The [step reference](../reference/steps.md#expectations) lists every expectation and its arguments.
