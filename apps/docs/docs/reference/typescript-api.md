---
sidebar_position: 3
title: TypeScript API
---

# TypeScript API

```ts
import { test, beforeEach, afterEach, beforeAll, afterAll } from "@hopperci/core/test";

test(name: string, fn: (args) => Promise<void>): void;
test(name: string, options: TestOptions, fn: (args) => Promise<void>): void;
beforeEach(fn: (args) => Promise<void>): void;
afterEach(fn: (args) => Promise<void>): void;
beforeAll(fn: (args) => Promise<void>): void;
afterAll(fn: (args) => Promise<void>): void;
```

## `beforeEach` and `afterEach`

They apply to every test in the file they're called in, wherever they appear in it. `beforeEach` runs after the
test's players have joined, and `afterEach` runs after the test body, also when the test or `beforeEach` failed.
Both receive the same arguments as the test. With several of each, they run in the order you called them.

```ts
beforeEach(async ({ server }) => {
  await server.console("eco set alice 100");
});

afterEach(async ({ server }) => {
  await server.console("eco reset");
});
```

## `beforeAll` and `afterAll`

They run once per file. `beforeAll` runs before the first test in the file and `afterAll` after the last one.
They receive `{ server, expect, player, join, step }`. No players are online, and a player you `join` leaves when
the hook ends. If `beforeAll` throws, Hopper skips every test in the file and still runs `afterAll`. A hook shows
up in the results only when it fails, and then it fails the run.

```ts
beforeAll(async ({ server }) => {
  await server.console("arena create test_arena");
});

afterAll(async ({ server }) => {
  await server.console("arena delete test_arena");
});
```

## `TestOptions`

| Field | Type | Meaning |
|---|---|---|
| `players` | `string[]` | Bots that join before the test body runs. |
| `op` | `string[]` | Players made operator. |
| `permissions` | `Record<string, string[]>` | Permission nodes per player. |
| `events` | `string[]` | Event classes to record from the start. |
| `timeout` | `string \| number` | Default expectation timeout: `"10s"` or milliseconds. |

## Arguments

`fn` receives `{ server, expect, player, join, step, ...players }`. Each player from `options.players` is also a
property under its plain name.

## Players

| Member | Signature |
|---|---|
| `name` | `string`, the name the bot joined with (with suffix) |
| `bot` | the Mineflayer `Bot` |
| `command` | `(cmd: string) => Promise<void>` |
| `say` | `(text: string) => Promise<void>` |
| `click` | `(opts: { slot?: number; item?: string; button?: "left" \| "right" \| "shift" }) => Promise<void>` |
| `closeWindow` | `() => Promise<void>` |
| `hold` | `(item: string \| number) => Promise<void>` |
| `use` | `() => Promise<void>` |
| `useOn` | `(at: Vec3) => Promise<void>` |
| `place` | `(at: Vec3, item?: string) => Promise<void>` |
| `dig` | `(at: Vec3) => Promise<void>` |
| `attack` | `(target: string) => Promise<void>` |
| `goto` | `(at: Vec3, timeoutMs?: number) => Promise<void>` |
| `look` | `(at: Vec3) => Promise<void>` |
| `jump` | `() => Promise<void>` |
| `drop` | `(item?: string, all?: boolean) => Promise<void>` |
| `respawn` | `() => Promise<void>` |
| `leave` | `() => Promise<void>` |

`Vec3` here is `{ x, y, z, world? }`.

## `server`

| Member | Signature |
|---|---|
| `console` | `(command: string) => Promise<string[]>`, returns the output lines |
| `give` | `(player, item, amount?, name?) => Promise<void>` |
| `setBlock` | `(at, type) => Promise<void>` |
| `fill` | `(from, to, type) => Promise<void>` |
| `teleport` | `(player, at) => Promise<void>` |
| `op` | `(player, value?) => Promise<void>` |
| `permission` | `(player, node, value?) => Promise<void>` |
| `tick` | `(action: "freeze" \| "unfreeze" \| "step" \| "sprint", count?) => Promise<void>` |
| `subscribe` | `(events: string[]) => Promise<void>` |
| `player` | `(name) => Promise<PlayerState \| null>`: location, health, inventory, open window and more |
| `block` | `(at) => Promise<{ type: string; data: string }>` |
| `readFile` | `(path) => Promise<string>`, relative to the server root |
| `balance` | `(player) => Promise<number>`, needs Vault |
| `placeholder` | `(player, text) => Promise<string>`, needs PlaceholderAPI |
| `scoreboard` | `(player) => Promise<{ title; lines } \| null>` |
| `entities` | `(opts: { location?, radius?, type? }) => Promise<Entity[]>` |
| `hasPermission` | `(player, node) => Promise<boolean>` |

## `expect`

Each method mirrors a YAML expectation and takes the same options, plus `timeoutMs`, `not` and `withinMs`.
Methods that take a player accept the player object or a name.

| Method | YAML |
|---|---|
| `expect.chat(player, match)` | `expect.chat` |
| `expect.actionbar(player, match)` | `expect.actionbar` |
| `expect.title(player, match)` | `expect.title` |
| `expect.window(player, opts)` | `expect.window` |
| `expect.inventory(player, opts)` | `expect.inventory` |
| `expect.block(at, { is })` | `expect.block` |
| `expect.player(name, opts)` | `expect.player` |
| `expect.permission(player, opts)` | `expect.permission` |
| `expect.consoleOutput(opts)` | `expect.console` |
| `expect.log(match)` | `expect.log` |
| `expect.event(opts)` | `expect.event` |
| `expect.balance(player, opts)` | `expect.balance` |
| `expect.placeholder(player, opts)` | `expect.placeholder` |
| `expect.scoreboard(player, opts)` | `expect.scoreboard` |
| `expect.kicked(player, opts)` | `expect.kicked` |
| `expect.file(path, match)` | `expect.file` |
| `expect.entity(opts)` | `expect.entity` |

`match` is `{ contains } | { equals } | { matches }`, where `matches` takes a string or a `RegExp`.
