---
sidebar_position: 2
title: TypeScript tests
---

# TypeScript tests

Use TypeScript when a test needs loops, computed values or direct access to the bot. Hopper runs every
`*.test.ts` (or `.test.js`, `.test.mjs`) file in the tests folder. You don't need a `package.json` or a build
step: Hopper compiles the file on the fly and resolves `@hopperci/core/test` for you.

```ts title="hopper/tests/shop.test.ts"
import { test } from "@hopperci/core/test";

test("buying bread twice costs 10 coins", { players: ["carol"], events: ["ShopPurchaseEvent"] }, async ({ server, carol, expect }) => {
  await server.console(`eco set ${carol.name} 12`);
  for (let i = 0; i < 2; i++) {
    await carol.command("shop");
    await expect.window(carol, { title: "Shop" });
    await carol.click({ slot: 11 });
    await expect.event({ type: "ShopPurchaseEvent", where: { item: "bread" } });
    await carol.closeWindow();
  }
  await expect.inventory(carol, { has: "bread", count: 2 });
  await expect.consoleOutput({ command: `balance ${carol.name}`, contains: "2 coins" });
});
```

## `test(name, options?, fn)`

`options` takes the same fields as a YAML test: `players`, `op`, `permissions`, `events`, `timeout`.

`fn` receives:

| Name | What |
|---|---|
| `server` | Console commands and server state. See [ServerApi](../reference/typescript-api.md#server). |
| `expect` | Every expectation from YAML as a method. See [Expectations](../reference/typescript-api.md#expect). |
| one entry per player | `carol` in the example above: the bot, with `command`, `say`, `click`, `place` and the other actions. |
| `player(name)` | Look up a joined player by name. |
| `join(name)` | Join an extra player during the test. |
| `step(label, fn)` | Wrap your own code as a named step in the report. |

## Shared setup and cleanup

`beforeEach(fn)` and `afterEach(fn)` run around every test in the file and receive the same arguments. `afterEach`
also runs when the test failed. See [`beforeEach` and `afterEach`](../reference/typescript-api.md#beforeeach-and-aftereach).

`beforeAll(fn)` and `afterAll(fn)` run once per file, before the first test and after the last. See
[`beforeAll` and `afterAll`](../reference/typescript-api.md#beforeall-and-afterall).

## Player names

In TypeScript, Hopper does not rewrite strings for you. Each bot joins with a suffix (`carol_x81k`), so use
`carol.name` wherever the server needs the real name:

```ts
await server.console(`eco set ${carol.name} 12`);   // right
await server.console("eco set carol 12");            // wrong: there is no player called carol
```

## Using Mineflayer directly

`carol.bot` is the underlying [Mineflayer](https://github.com/PrismarineJS/mineflayer) bot. Use it when the
helpers don't cover a case:

```ts
await step("carol eats bread", async () => {
  await carol.bot.equip(carol.bot.inventory.items().find((i) => i.name === "bread"), "hand");
  await carol.bot.consume();
});
```

Wrap direct bot calls in `step()` so they show up in the report.

## Editor support

For autocompletion, add the package as a dev dependency of your plugin repo:

```bash
npm install --save-dev @hopperci/core
```

Hopper itself does not need it.
