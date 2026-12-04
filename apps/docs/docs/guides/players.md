---
sidebar_position: 4
title: Players
---

# Players

Each name in `players` is a Mineflayer bot that joins the server over the network, the same way a real client
does. The server runs in offline mode, so any name works.

## Unique names

Offline-mode servers derive a player's UUID from their name. If two tests both use `alice`, your plugin sees the
same player twice and carries data (balances, cooldowns, stats) from one test into the next.

Hopper prevents that: each test's bots join with a random suffix. `alice` joins as `alice_k3f9`. In YAML tests,
Hopper rewrites `alice` to `alice_k3f9` everywhere in the test before it runs: step keys, commands, chat text and
expected values.

```yaml
- alice: /pay bob 20                                     # runs as: /pay bob_7xq2 20
- expect.chat: { player: bob, contains: "alice paid" }   # checks for: "alice_k3f9 paid"
```

Hopper cuts names to 11 characters before the suffix to stay within Minecraft's 16-character limit. It replaces
whole words only, so `alicex` stays `alicex`.

Turn it off for one test with `uniqueNames: false`, or for the project in hopper.yml. TypeScript tests get the
suffix too, but no rewriting. Use `carol.name`.

## Starting state

At the start of each test, every bot:

- joins at world spawn,
- has an empty inventory and no armor or effects,
- is in survival mode with full health and food, level 0,
- is not an operator, unless listed under `op`.

Between tests Hopper resets the players while they are still online, then disconnects them.

## Actions

| Step | Does |
|---|---|
| `alice: /cmd args` | runs a command |
| `alice: text` | sends a chat message |
| `alice.click: { slot: 13 }` | left-clicks a slot in the open window. Use `button: right` or `shift` for other clicks |
| `alice.click: { item: diamond_sword }` | clicks the first slot holding that item (type or display name) |
| `alice.closeWindow` | closes the open window |
| `alice.hold: diamond_sword` | moves the item to the hand |
| `alice.use` | right-clicks with the held item |
| `alice.useOn: [x, y, z]` | right-clicks a block: signs, chests, buttons |
| `alice.place: { at: [x, y, z], item: stone }` | places a block |
| `alice.dig: [x, y, z]` | breaks a block |
| `alice.attack: bob` | hits the nearest player or entity with that name or type |
| `alice.goto: [x, y, z]` | walks there with pathfinding |
| `alice.leave` / `alice.join` | disconnects / reconnects |

The [step reference](../reference/steps.md#player-actions) has the full list.

## Window slots

Slots count from 0 at the top left of the open container. A 27-slot chest GUI has slots 0 to 26. The player's
own inventory follows after that and Hopper ignores it for `expect.window`. Run the agent's `try_steps` or a test
with `expect.window` to see which item sits in which slot: the report prints every slot.
