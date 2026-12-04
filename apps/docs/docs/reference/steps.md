---
sidebar_position: 1
title: Steps
---

# Step reference

Every step in a YAML test is a mapping with one key. You can write steps without arguments bare
(`- alice.closeWindow`). Coordinates are `[x, y, z]` or `{ x, y, z, world }`. Item and block names are Minecraft
ids without the namespace: `diamond_sword`, `oak_planks`.

## Player actions

`alice` stands for any name in the test's `players` list.

| Step | Arguments | Does |
|---|---|---|
| `alice: <text>` | text | Runs a command when the text starts with `/`, chats otherwise. |
| `alice.brain` | brain name, module path, `{ use, ...options }`, or `off` | Lets the bot play on its own. See [Bots that play](../guides/bots-that-play.md). |
| `alice.say` | text | Sends a chat message. |
| `alice.command` | command, with or without `/` | Runs a command. |
| `alice.click` | `{ slot }` or `{ item }`, optional `button: left \| right \| shift` | Clicks a slot in the open window. `item` matches an item id or part of the display name. A number or a string works as shorthand. |
| `alice.closeWindow` | | Closes the open window. |
| `alice.hold` | item id, or hotbar slot 0-8 | Puts the item in the main hand. |
| `alice.use` | | Right-clicks with the held item. |
| `alice.useOn` | coordinates | Right-clicks a block. |
| `alice.place` | `{ at, item? }` | Places the held item, or `item`, at `at`. Needs a solid neighbour. |
| `alice.dig` | coordinates | Breaks a block. |
| `alice.attack` | player name or entity type | Hits the nearest match. |
| `alice.goto` | coordinates | Walks there with pathfinding, within 1 block. Fails after 30 seconds. |
| `alice.look` | coordinates | Turns to face a point. |
| `alice.jump` | | Jumps once. |
| `alice.sneak` | `true` / `false` | Starts or stops sneaking. |
| `alice.sprint` | `true` / `false` | Starts or stops sprinting. |
| `alice.drop` | item id, or `{ item, all: true }` | Drops one item, a whole stack, or the held stack when empty. |
| `alice.respawn` | | Respawns after death. |
| `alice.leave` | | Disconnects. |
| `alice.join` | | Connects again. |

## Server steps

| Step | Arguments | Does |
|---|---|---|
| `console` | command | Runs a console command and records its output. |
| `wait` | `20t`, `1.5s`, `200ms` | Waits. Prefer expectations. |
| `tick.freeze` | | Freezes the game clock (1.20.3+). |
| `tick.step` | number of ticks | Runs that many ticks while frozen and waits for them. |
| `tick.unfreeze` | | Unfreezes the clock. |
| `setBlock` | `{ at, type }` | Sets a block. |
| `fill` | `{ from, to, type }` | Fills a box, up to 32,768 blocks. |
| `give` | `{ player, item, amount?, name? }` | Gives an item, optionally with a display name. |
| `teleport` | `{ player, at }` | Teleports a player. |
| `op` / `deop` | player | Makes a player operator or removes it. |
| `permission` | `{ player, node, value? }` | Sets a permission node (default `true`). |
| `subscribe` | list of event names | Starts recording events. `expect.event` does this on its own. |
| `clock.set` | ISO date-time | Sets the wall clock plugins see. See [Time control](../guides/time-control.md). |
| `clock.advance` | `90s`, `15m`, `2h`, `3d`, `1w` | Moves that clock forward (or back with `-`). |
| `sql` | `{ service, query, params? }` | Runs a statement on a database from `services:`. |

## Proxy networks

In a [proxy network](../config/networks.md), add `@<server>` to any server step or expectation to pick the
backend: `console@arena: say hi`, `expect.block@lobby: { ... }`. Without it, steps about a player go to the
player's backend and the rest to `network.default`.

## Expectations

Every expectation retries until it passes or its timeout runs out. All of them accept:

| Argument | Meaning |
|---|---|
| `timeout` | override the wait: `10s` |
| `not: true` | pass only if the check never succeeds during `within` |
| `within` | how long `not` watches, default `1s` |

Text arguments: `contains` (case-insensitive), `equals`, or `matches` (a regex, `"/pattern/flags"`).

| Step | Arguments | Passes when |
|---|---|---|
| `expect.chat` | `player`, text | the player received a chat or system message matching the text since the last action |
| `expect.noChat` | `player`, text | no such message arrives within `within` |
| `expect.actionbar` | `player`, text | an action bar message matches |
| `expect.title` | `player`, text | a title or subtitle matches |
| `expect.window` | `player`, `title?`, `slot?`, `item?` | the player has a window open with that title, and the slot or window holds the item |
| `expect.window` | `player`, `closed: true` | the player has no window open |
| `expect.inventory` | `player`, `has` or `lacks`, `count?`, `name?` | the inventory (and armor) holds the item, an exact `count` of it, or none |
| `expect.block` | `at`, `is` | the block at `at` is of type `is` |
| `expect.player` | `name`, any of `gamemode`, `health`, `op`, `world`, `online`, `near: { at, radius }` | every given property matches |
| `expect.permission` | `player`, `node`, `value?` | `hasPermission(node)` returns `value` (default `true`) |
| `expect.console` | `command`, text | the output of the console command matches |
| `expect.log` | text | a WARN or ERROR log line or stack trace matches |
| `expect.event` | `type`, `count?`, `where?` | events of that class fired. See [Events](../guides/events-and-logs.md) |
| `expect.balance` | `player`, `equals` / `atLeast` / `atMost` | the Vault balance matches. Needs Vault and an economy plugin |
| `expect.placeholder` | `player`, `text`, text match | PlaceholderAPI resolves `text` to a match. Needs PlaceholderAPI |
| `expect.scoreboard` | `player`, `title?`, `contains?` | the player's sidebar has that title or a line containing the text |
| `expect.kicked` | `player`, `contains?` | the player got kicked, with a matching reason |
| `expect.file` | `path`, text | a file in the server folder matches. `path` is relative to the server root |
| `expect.entity` | `type`, `near: { at, radius }`, `count?` | entities of that type are near the point |
| `expect.server` | `player`, `is` | in a proxy network, the player is connected to that backend |
| `expect.bossbar` | `player`, text, `progress?: { min, max }`, `color?` | the player sees a matching boss bar (1.9+). See [The HUD](../guides/hud.md) |
| `expect.tablist` | `player`, `header?`, `footer?`, `has?`, `lacks?` | the tab list header, footer and player list match |
| `expect.nametag` | `player`, `of`, `prefix?`, `suffix?`, text | `player` sees that prefix, suffix or full tag on `of` |
| `expect.hologram` | `near: { at, radius }`, text, `player?` | floating text near the point matches |
| `expect.particle` | `player`, `type`, `count?`, `near?` | the player received at least `count` particles of that type since the last action |
| `expect.sound` | `player`, `name`, `near?` | the player heard a sound whose id contains `name` since the last action |
| `expect.sql` | `service`, `query`, `params?`, `equals?` / `rows?` / `contains?` | the query result matches. Rows are lists of values, e.g. `equals: [[100]]` |

## Load tests

A test with a `load:` section joins many bots and checks `limits:` on server performance. See
[Performance and load tests](../guides/performance.md).

## Restarts, upgrades, fuzz and soak tests

| Step or section | Does |
|---|---|
| `restart` | restarts the server in place and online players join again. `restart@arena`, `restart: { rejoin: false }` |
| `upgrade: { from, steps }` | boots an older build, runs `upgrade.steps`, swaps in the build under test, then runs `steps`. See [Restarts and upgrades](../guides/restarts-and-upgrades.md) |
| `fuzz:` | runs every plugin command with bad arguments as op and as a plain player. See [Fuzzing](../guides/fuzzing.md) |
| `soak:` | repeats a cycle and checks heap, listeners, tasks and players kept after quitting. See [Soak tests](../guides/soak-tests.md) |
