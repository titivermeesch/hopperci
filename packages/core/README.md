# @hopperci/core

The engine behind [`hopperci`](https://www.npmjs.com/package/hopperci): reads `hopper.yml`, downloads servers and
plugins, starts servers with the Hopper harness plugin, drives Mineflayer bots and runs tests.

Most people install the CLI instead. Add this package as a dev dependency for TypeScript tests with editor support:

```bash
npm install --save-dev @hopperci/core
```

```ts
import { test } from "@hopperci/core/test";

test("buying bread costs 5 coins", { players: ["carol"] }, async ({ server, carol, expect }) => {
  await server.console(`eco set ${carol.name} 5`);
  await carol.command("shop");
  await carol.click({ slot: 11 });
  await expect.inventory(carol, { has: "bread" });
});
```

Programmatic use:

```ts
import { loadProject, prepareRun, executeRun } from "@hopperci/core";

const project = loadProject(".");
const { runDir } = await prepareRun(project);
const result = await executeRun(runDir);
console.log(result.status, result.summary);
```

Documentation: https://titivermeesch.github.io/hopperci
