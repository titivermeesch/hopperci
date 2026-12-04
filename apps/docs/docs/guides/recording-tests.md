---
title: Recording tests
---

# Recording tests

Play the scenario yourself and let Hopper write the test. `hopper record` starts a test server with your plugin,
you join it with your own Minecraft client, and Hopper turns what you do into YAML steps. It then replays those
steps with a bot on a fresh server and adds the messages, windows, blocks and items it saw as suggested
expectations.

```bash
hopper record shop-buy-sword --op
```

```text
hopper record  shop-buy-sword

  Join 127.0.0.1:43661 with Minecraft 1.21.4 (offline mode, any name).
  Play the scenario. /hopper expect block|inventory|here|chat|gui adds a check, /hopper stop or Ctrl+C here ends it.

  Steve plays as "alice"
  + alice command /eco give Steve 150
  + alice command /shop
  + alice open Shop
  + alice click slot 13 in "Shop"
  + alice close Shop

  replaying on a fresh server to suggest expectations

  wrote hopper/tests/shop-buy-sword.yml (5 steps)
```

```yaml title="hopper/tests/shop-buy-sword.yml"
# Recorded with hopper record. Lines after a '# seen during the replay' comment are suggested
# expectations: keep the ones that matter, delete the rest.
name: shop buy sword
players: [ alice ]
op: [ alice ]
steps:
  - { alice: /eco give alice 150 }
  # seen during the replay
  - { expect.chat: { player: alice, contains: "[Shop] alice now has 150 coins." } }
  - { alice: /shop }
  # seen during the replay
  - { expect.window: { player: alice, title: Shop } }
  - { alice.click: { slot: 13 } }
  # seen during the replay
  - { expect.chat: { player: alice, contains: "[Shop] Purchased Diamond Sword for 100 coins." } }
  - alice.closeWindow
  # inventories at the end of the replay
  - { expect.inventory: { player: alice, has: diamond_sword, count: 1 } }
```

## Joining

The server runs in offline mode on your machine, so any username works. Use the Minecraft version Hopper prints:
the first platform and version from hopper.yml, or `--version`. Add the address as a server in your client's
multiplayer list.

## What gets recorded

| You do | Step |
|---|---|
| run a command | `alice: /cmd args` |
| chat | `alice: text` |
| click a slot in an open container or GUI | `alice.click: { slot: 13 }` (with `button: right` or `shift`) |
| close a container | `alice.closeWindow` |
| place a block | `alice.place: { at: [x, y, z], item: stone }` |
| break a block | `alice.dig: [x, y, z]` |
| right-click a button, chest, sign or other interactive block | `alice.useOn: [x, y, z]` |
| right-click with an item in the air | `alice.use` |
| change the held item | `alice.hold: diamond_sword` |
| drop an item | `alice.drop: dirt` |
| hit a player or mob | `alice.attack: zombie` |
| walk more than a few blocks before an action | `alice.goto: [x, y, z]` |
| leave and join again | `alice.leave`, `alice.join` |

Your real username becomes `alice` everywhere in the test, including in commands such as `/eco give Steve 150`.
More players who join during the recording become `alice2`, `alice3`. Choose another name with `--player`.

## Suggested expectations

After you stop, Hopper boots a fresh copy of the server and replays your steps with a bot, one step at a time.
It adds what the bot saw after each step:

- the first chat lines it received,
- a title, if one appeared,
- the window it had open,
- the block at a position you placed or broke,
- at the end, the items in each inventory.

Hopper marks them with comments. Keep the checks that describe the behaviour you care about and delete the rest.
If a step fails during the replay, Hopper stops replaying, writes the test anyway and tells you which step
failed.

## Checks while you play

Type these in chat to put a check at that point in the test. Hopper answers in chat with what it will check.

| Command | Check |
|---|---|
| `/hopper expect block` | the block you look at (within 6 blocks) stays that type: `expect.block` |
| `/hopper expect inventory` | your inventory holds these items in these counts: one `expect.inventory` per item type |
| `/hopper expect here` | you stand within 3 blocks of this spot: `expect.player` with `near` |
| `/hopper expect chat` | the last chat message you got: `expect.chat` |
| `/hopper expect gui` | the menu you just closed had this title and these items: `expect.window` |

You can't type in chat while a menu is open, so for `/hopper expect gui` open the menu, do what you want in it,
close it, then run the command. Hopper puts the checks where the menu was still open, just before the close, and
checks the title and each item slot. It skips empty slots and glass panes, so filler doesn't end up in the test.
Delete the slot checks you don't care about.

Hopper fills in `/hopper expect chat` during the replay and puts the check right after the step that caused the
message, because `expect.chat` only looks at messages since the last action. With `--no-replay` the test gets
a comment there instead.

The replay runs your checks too. A check that fails stops the replay, and Hopper tells you which one.

## Options

| Option | Meaning |
|---|---|
| `[name]` | file name for the test, default `recorded-<date>` |
| `--op` | make you operator on the server, and the test player operator in the test |
| `--player <name>` | name for the recorded player in the test, default `alice` |
| `--version <v>` | server version to record on |
| `--no-replay` | write the steps without suggested expectations |
| `--no-build` | skip the build command |
| `--force` | overwrite an existing test file |

## Tips

- Tests start from an empty inventory in survival mode. If you used creative mode or items you already had,
  add `give:` steps at the start or record with `--op` and hand yourself items with commands.
- Stand still between actions that depend on where you look, because Hopper records block positions, not camera angles.
- Recording works best for flows built on commands and GUIs. For combat or movement-heavy scenarios, give bots a
  [brain](./bots-that-play.md) instead.
