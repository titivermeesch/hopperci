# Hopper

End-to-end tests for Minecraft server plugins. Hopper boots a real server with your
plugin, connects bot players, runs your scenarios and reports what each player saw.

```yaml
# hopper/tests/buy-sword.yml
name: player buys a diamond sword
players: [alice]
steps:
  - console: eco set alice 150
  - alice: /shop
  - expect.window: { player: alice, title: Shop, slot: 13, item: diamond_sword }
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: "Purchased Diamond Sword" }
  - expect.inventory: { player: alice, has: diamond_sword }
```

```
$ hopper test
hopper  ExampleShop 1.0.0

  paper 1.21.4  booted in 12.6s
    ■ player buys a diamond sword                        1.1s
    ■ paying a negative amount is rejected               6.2s
      output of "balance bob_p4mg" is not containing "bob_p4mg has 50 coins."

  ■ 1 passed · 1 failed  21.0s
```

The documentation is in `apps/docs` (Docusaurus). `pnpm run docs` serves it on http://localhost:3030/hopperci/.

## Quick start

```sh
npm i -g hopperci
cd my-plugin
hopper init          # writes hopper.yml and hopper/tests/smoke.yml
hopper test          # builds the plugin, boots the server, runs the tests
hopper generate "cover /pay and the shop GUI"   # the agent writes tests (needs ANTHROPIC_API_KEY)
```

Hopper is only tested on Linux for now. On Windows, WSL2 is the closest match.

You need Node 22 or newer and Docker, or the JDKs your server versions need (8 for 1.8-1.16, 17 for 1.17-1.20.4, 21 for
1.20.5-1.21, 25 for 26.x). Hopper uses a local JDK only when its major version matches exactly. Otherwise it runs
the server in an `eclipse-temurin` container with the right JDK.

`hopper test --sandbox` runs each server in a container on an internal Docker network: no internet, read-only
root filesystem, CPU and memory limits.

## hopper.yml

```yaml
server:
  platform: paper            # paper | folia | purpur, or a list
  version: ["1.20.6", "1.21.4", "latest"]
  properties: { difficulty: easy }
  world: flat                # flat | void | normal | path to a world folder
plugin: build/libs/*.jar
build: ./gradlew shadowJar
plugins:                     # dependencies
  - modrinth:luckperms
  - hangar:EssentialsX/Essentials
  - spigot:34315
  - url:https://example.com/Vault.jar
  - ./libs/SomeDep.jar
files:
  plugins/MyShop/config.yml: ./test-config.yml
tests: hopper/tests
timeout: 5s
ignoreLogs: ["Could not check for updates"]
```

The first run writes `hopper.lock` with the exact server build and the sha256 of every dependency jar. Commit
it. Later runs refuse jars that changed, and `hopper test --update-lock` re-resolves them.

## Writing tests

YAML covers most plugins. The full step list lives in [docs/test-format.md](docs/test-format.md). Every
`expect.*` step retries until it passes or times out, so you rarely need `wait`.

TypeScript works for anything YAML can't express:

```ts
import { test } from "@hopperci/core/test";

test("buying bread twice costs 10 coins", { players: ["carol"], events: ["ShopPurchaseEvent"] }, async ({ server, carol, expect }) => {
  await server.console(`eco set ${carol.name} 12`);
  for (let i = 0; i < 2; i++) {
    await carol.command("shop");
    await carol.click({ slot: 11 });
    await expect.event({ type: "ShopPurchaseEvent", where: { item: "bread" } });
    await carol.closeWindow();
  }
  await expect.inventory(carol, { has: "bread", count: 2 });
});
```

Each test gets fresh bots with a random suffix (`alice` joins as `alice_k3f9`), so offline-mode UUIDs and plugin
data from one test can't leak into the next. Hopper rewrites `alice` everywhere in a YAML test. In TypeScript use
`carol.name`. Turn it off with `uniqueNames: false`.

A test fails when the plugin under test logs an error with a stack trace, or when Paper's watchdog reports a
stalled main thread.

## How it works

```
hopper test
  prepare   download server jars and dependencies, write server folders     (network)
  execute   per server: boot, connect harness, run tests with bots           (no network)
```

- `harness/` is a small plugin Hopper drops into every server. Over a local socket it runs console commands,
  reads inventories, blocks, permissions and plugin files, records Bukkit events and log errors, and controls
  `/tick freeze` and `/tick step`.
- Bots are Mineflayer clients. When a server runs a newer protocol than Mineflayer supports, Hopper installs
  ViaVersion and ViaBackwards and the bots join with the newest protocol they know.
- `packages/agent` is the test-writing agent. It reads plugin.yml, the bundled configs and your source, explores
  the plugin on a live sandbox server, writes tests, runs them and reports suspected plugin bugs.

## Repository

| Path | What |
|---|---|
| `harness/` | Java plugin injected into test servers |
| `packages/core` | config, downloads, server process, bots, runner, results |
| `packages/cli` | the `hopper` command |
| `packages/agent` | test-writing agent (Claude API) |
| `apps/docs` | documentation site (Docusaurus) |
| `docker/runner.Dockerfile` | sandbox image |
| `action/` | GitHub Action |
| `examples/shop-plugin` | sample plugin with two planted bugs and tests that catch them |
| `examples/vanilla-matrix` | vanilla checks across Paper 1.8.8 to 1.21.4 |

Build:

```sh
pnpm install
pnpm harness   # needs Java 21 + Gradle
pnpm build
cd examples/shop-plugin && node ../../packages/cli/dist/index.js test --no-build
```
