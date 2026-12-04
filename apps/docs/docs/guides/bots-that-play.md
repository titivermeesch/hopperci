---
sidebar_position: 8
title: Bots that play
---

# Bots that play

Scripted steps cover commands and GUIs. For combat, minigames and anything with movement, give a bot a **brain**:
code that runs every tick and plays on its own while your test waits for the outcome.

```yaml title="hopper/tests/pvp.yml"
name: two fighters settle it
players: [red, blue]
steps:
  - give: { player: red, item: iron_sword }
  - give: { player: blue, item: iron_sword }
  - red.brain: { use: fighter, skill: 0.8 }
  - blue.brain: { use: fighter, skill: 0.4 }
  - expect.chat: { player: red, matches: "/(red|blue)\\S* was slain by (red|blue)/", timeout: 60s }
```

`alice.brain: off` stops a brain. Hopper stops every brain when the test ends.

## Built-in brains

| Brain | Does | Options |
|---|---|---|
| `idle` | stays online and does nothing | |
| `wander` | walks around its start point, looks around, jumps now and then | `radius` (8) |
| `fighter` | melee PvP: picks the nearest enemy, chases with pathfinding, strafes, jumps for critical hits, backs off on low health, equips its best sword or axe | `skill` 0 to 1 (0.6), `targets` `players` / `mobs` / `all`, `ignore` (names), `range` (24), `teams` (true: skip players on its scoreboard team) |

`skill` changes aim error, reaction time, attack timing and how often the bot strafes or crits. The fighter uses
the 1.9+ attack cooldown on new servers and fast clicking on 1.8.

## A minigame test

Queue bots into a match, turn the brains on once it starts, and wait for the winner. This example assumes a
duels plugin with `/duel`, a "Fight!" title and a stats file:

```yaml title="hopper/tests/duels.yml"
name: a duel ends with a winner
players: [p1, p2]
steps:
  - p1: /duel p2
  - p2: /duel accept
  - expect.title: { player: p1, contains: "Fight!", timeout: 20s }
  - p1.brain: { use: fighter, skill: 0.9 }
  - p2.brain: { use: fighter, skill: 0.3 }
  - expect.title: { player: p1, matches: "/(Victory|Defeat)/", timeout: 3m }
  - expect.file: { path: plugins/Duels/stats.yml, contains: "wins: 1" }
```

Shorten your plugin's timers through `files:` in hopper.yml so a match fits in a test.

## Your own brain

A brain is a module in your tests folder that exports a function. It gets the
[Mineflayer](https://github.com/PrismarineJS/mineflayer) bot, the options from the test and a small helper API,
and returns a function that stops it:

```js title="hopper/tests/brains/greeter.mjs"
export default function greeter(bot, options, api) {
  const greeted = new Set();
  const onTick = () => {
    for (const e of Object.values(bot.entities)) {
      if (e.type !== "player" || e === bot.entity || greeted.has(e.username)) continue;
      if (e.position.distanceTo(bot.entity.position) <= (options.range ?? 5)) {
        greeted.add(e.username);
        bot.chat(`${options.greeting ?? "hello"} ${e.username}`);
        api.log(`greeted ${e.username}`);
      }
    }
  };
  bot.on("physicsTick", onTick);
  return () => bot.removeListener("physicsTick", onTick);
}
```

```yaml
- host.brain: { use: brains/greeter.mjs, greeting: welcome }
```

| `api` | |
|---|---|
| `api.log(text)` | adds a line to the test's timeline |
| `api.Vec3` | the `vec3` class |
| `api.pathfinder` | `mineflayer-pathfinder` (`goals`, `Movements`) |

Brain modules can `import` from `vec3`, `mineflayer`, `mineflayer-pathfinder` and `minecraft-data` without a
`package.json`, because Hopper provides them. Put brains in a folder under your tests folder. Hopper only runs files
ending in `.yml` or `.test.ts` as tests.

Tips for brains that play a real game:

- Read state from what a client sees: entities, the scoreboard (`bot.scoreboards`, `bot.teamMap`), titles,
  inventory.
- React on `physicsTick` and throttle heavy work to every few ticks.
- Give brains a `skill` option so you can pit a strong bot against a weak one and test both outcomes.
- Clean up in the returned function: remove listeners, clear control states, stop pathfinding.

## Brains in load tests

`load.brain` gives every bot the same brain:

```yaml
load:
  bots: 40
  commands: ["/play fireball"]
  brain: { use: brains/fireball.mjs, skill: 0.5 }
  duration: 3m
limits:
  tps: { min: 18 }
  mspt: { p95: 50 }
```

That runs 40 bots playing real matches while Hopper measures the server.

## Mineflayer fixes

Hopper patches known Mineflayer bugs on every bot, so a brain doesn't fail for reasons unrelated to your plugin:

- item use sends the bot's real aim on 1.21.2+ instead of facing yaw 0,
- 1.21.4 velocity packets and 1.21.3+ explosion knockback no longer turn into NaN,
- bots send 1.21.4's `player_loaded`, so the server accepts their item use right after joining,
- game mode changes sent in the newer format reach `bot.game.gameMode`,
- a bot never sends a non-finite position, which would get it kicked.
