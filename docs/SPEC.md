# Hopper internal spec

This file is the contract between the parts of the repo. If you change a contract, change it here first.

```
hopper/
  harness/                Java Paper plugin "HopperHarness", injected into every test server
  examples/shop-plugin/   Small Paper plugin + hopper tests, used to dogfood everything
  packages/core/          @hopperci/core  : config, server prep, server process, bots, test runner, results
  packages/agent/         @hopperci/agent : test-writing agent (Claude API)
  packages/cli/           hopperci        : the `hopper` command
  apps/docs/              documentation site (Docusaurus)
  action/                 GitHub Action
```

Package manager: pnpm workspaces. Node 22+. TypeScript, ESM everywhere.

---

## 1. Harness protocol (harness <-> core)

The harness plugin listens on `127.0.0.1:${HOPPER_HARNESS_PORT}` (env var, default 25580; system property
`hopper.harness.port` also accepted). Transport: TCP, UTF-8, one JSON object per line (`\n` terminated).
Single client at a time is enough, but multiple must not crash it.

Request:  `{"id": 1, "op": "console", "args": {...}}`
Response: `{"id": 1, "ok": true, "result": ...}` or `{"id": 1, "ok": false, "error": "message"}`
Push:     `{"push": "log" | "event" | "ready", "data": {...}}` (no id)

All game-state ops run on the correct thread: Bukkit main thread via scheduler, or on Folia the global region
scheduler / entity scheduler / region scheduler as appropriate. Every op has a 10s timeout.

On enable the harness sends `{"push":"ready"}` to clients that connect after startup completes (i.e. after the
first server tick), so the core knows plugins are loaded.

Locations are `{"world": "world", "x": 0.5, "y": 64, "z": 0.5}`; `world` is optional in args (default: first world).

Item JSON (`Item`): `{"slot": 0, "type": "diamond_sword", "amount": 1, "name": "plain text display name or null",
"lore": ["plain text"], "enchants": {"sharpness": 2}}` - `type` is the lowercase Material key without namespace.
Text components are always converted to plain text (strip colors/formatting).

### Ops

| op | args | result |
|---|---|---|
| `ping` | - | `{harness: "1", server: "Paper", serverVersion: "1.21.4-232", mcVersion: "1.21.4", folia: false, tick: 1234, plugins: [{name, version, enabled}]}` |
| `console` | `{command}` (no leading slash) | `{output: [string], success: bool}` - output captured from the command sender (proxy around the console sender that records sendMessage calls) |
| `player` | `{name}` | `null` if offline, else `{name, uuid, online, op, gameMode, health, maxHealth, food, level, exp, location, flying, inventory: [Item], armor: [Item], heldSlot, openInventory: {title, type, size, items: [Item]} or null, effects: [{type, amplifier, duration}], scoreboardTags: []}`. `openInventory` is null when the open view is the player's own crafting view. |
| `permission` | `{player, node}` | `{value: bool, set: bool}` |
| `setPermission` | `{player, node, value}` | `{}` - on a PermissionAttachment owned by the harness (removed by `reset`) |
| `setOp` | `{player, value}` | `{}` |
| `block` | `{location}` | `{type, data}` (`data` = BlockData.getAsString()) |
| `setBlock` | `{location, type}` | `{}` |
| `fill` | `{from, to, type}` | `{count}` (max 32768 blocks) |
| `entities` | `{location?, radius?, type?}` | `[{uuid, type, name, location, customName}]` |
| `teleport` | `{player, location}` | `{}` |
| `give` | `{player, type, amount?, name?}` | `{}` |
| `clearInventory` | `{player}` | `{}` |
| `reset` | `{players?: [name]}` | `{}` - for each online player (or the listed ones): clear inventory, armor, effects, close inventory, set survival, full health/food, level 0, deop, remove all attachments the harness made, teleport to world spawn. Also unsubscribes nothing. |
| `subscribe` | `{events: [className]}` | `{subscribed: [className], missing: [className]}` - class names may be fully qualified or simple names; simple names are resolved by scanning org.bukkit.event.* known classes and every enabled plugin's jar entries for a class with that simple name that extends Event. Registers a MONITOR listener with ignoreCancelled=false. |
| `unsubscribeAll` | - | `{}` |
| `tick` | `{action: "freeze" \| "unfreeze" \| "step" \| "sprint", count?}` | `{tick}` - uses `Bukkit.getServerTickManager()` (1.20.4+). On older servers returns error `unsupported`. For `step`, resolves once the stepped ticks have run. |
| `currentTick` | - | `{tick}` (`Bukkit.getCurrentTick()`) |
| `placeholder` | `{player, text}` | `{text}` via PlaceholderAPI if installed, else error `PlaceholderAPI not installed` |
| `balance` | `{player}` | `{balance}` via Vault economy if installed, else error |
| `scoreboard` | `{player}` | `{title, lines: [string]}` of the player's sidebar objective (lines sorted by score desc, plain text) or null |
| `pluginInfo` | `{name}` | `{name, version, enabled, main, dataFolder, commands: {name: {description, usage, aliases, permission}}, permissions: [string], depend, softdepend}` |
| `readFile` | `{path}` | `{content}` - path relative to server root, must not escape it, max 1 MB |
| `holograms` | `{location, radius?}` | `[{type, text, location}]` - entities near the point with a visible custom name, and text displays |
| `clock` | `{action: get \| set \| advance \| reset, millis?}` | `{millis}` - the plugin wall clock; error when the server runs without the clock agent |

Implementation notes (harness as built):
- `console` also returns `error` (string or null) when the command threw; the harness logs the exception so it
  arrives as a `log` push.
- Log pushes from before any client connected are buffered (last 500) and flushed to the first client; `ready`
  is sent on connect when the server is already up.
- Bind address comes from `HOPPER_HARNESS_HOST` (default 127.0.0.1).
- On Folia, `fill` runs on the region of `from` only.

### Pushes

- `log`: `{level: "WARN" | "ERROR" | "SEVERE" ..., logger, message, thrown: string | null, plugin: string | null, tick}`.
  Sent for every log record of level WARN or above (both JUL and Log4j). `thrown` is the full stack trace text.
  `plugin` is the name of the plugin whose package appears first in the stack trace or whose logger name matches,
  null if unknown. Do not push harness's own logs.
- `event`: `{class: "com.example.ShopPurchaseEvent", name: "ShopPurchaseEvent", tick, cancelled: bool | null,
  fields: {key: string | number | boolean | null}}`. `fields` is built from public no-arg getters
  (`getX`/`isX`) declared on the event class and its superclasses below `Event`, values converted: primitives and
  strings as-is, Player/Entity -> name, Location -> "world x y z", ItemStack -> type key, enums -> lowercase name,
  anything else -> toString() truncated to 200 chars. Getter exceptions are skipped.

---

## 2. Project config (`hopper.yml`)

```yaml
name: MyShop                     # optional, defaults to folder name
server:
  platform: paper                # paper | folia | purpur  (single or list)
  version: "1.21.4"              # single or list -> matrix; "latest" allowed
  memory: 2G                     # default 2G
  properties:                    # merged into server.properties
    difficulty: peaceful
  world: flat                    # flat | void | normal | path/to/world-folder (default with from: the copied worlds)
  from: ./server                 # existing server folder as the base (plugins, configs, worlds); see "Server folders"
  exclude: ["plugins/AuthMe*"]   # globs left out of the from copy (no "/" = any depth)
  keepPlayerData: false          # copy playerdata/, stats/, advancements/
  worldArea: { center: [0, 0], radius: 1000 }   # or { overworld: {...}, nether: {...}, end: {...} }: only overlapping r.X.Z.mca
  jar: ./server/fork.jar         # with platform: custom and an explicit version; "from" = the root jar of server.from
plugin: build/libs/MyShop.jar    # the plugin under test (glob allowed, newest match wins)
build: ./gradlew shadowJar       # optional, run before tests unless --no-build
plugins:                         # dependency plugins
  - modrinth:luckperms           # modrinth:<slug>[@<version>]
  - hangar:EssentialsX/Essentials # hangar:<owner>/<slug>[@<version>]
  - url:https://example.com/Vault.jar
  - spigot:34315                 # spiget resource id (free resources only)
  - ./libs/SomeDep.jar           # local path
files:                           # files copied into the server dir before start
  plugins/MyShop/config.yml: ./test-config.yml     # from a local file
  plugins/MyShop/lang.yml:                          # or inline YAML (written as YAML)
    prefix: "[Shop]"
tests: hopper/tests              # dir with *.yml and *.test.ts files, default "hopper/tests"
uniqueNames: true                # random suffix per test for bot names (offline UUIDs come from names)
ignoreLogs: ["regex"]           # log lines that never fail a test
failOnWatchdog: true             # a Paper watchdog stall fails the running test
timeout: 5s                      # default wait for expect steps
failOnPluginErrors: true         # true: a stack trace from the plugin under test fails the test; all: from any plugin or the server
                                 # (default all when plugin: is missing); false: never
isolation: run                   # run (one server per cell, default) | file (fresh server folder per test file)
retries: 0                       # rerun failed tests up to N times (0-5); also per test: `retries: 2`
screenshots: failures            # failures (default) | off: PNG of the failing step's bot view
clock: "2030-01-02T03:04:05Z"    # start of the wall clock plugins see; also per test. Attaches the hopper-clock agent
services:                        # containers started per cell before the server
  mysql:
    image: mysql:8.4
    env: { MYSQL_ROOT_PASSWORD: hopper, MYSQL_DATABASE: shop }
    port: 3306                   # container port
    ready: "ready for connections.*port: 3306"   # regex on the container log; omit to wait for the TCP port
    command: []                  # optional container command
    timeout: 120                 # seconds
network:                         # multi-server: Velocity in front of several backends
  proxy: { platform: velocity, version: latest, plugins: [], files: {}, from: ./server/proxy }   # platform: velocity | bungeecord (version = Jenkins build number or latest)
  servers:
    lobby: { plugin: true, plugins: [], files: {}, properties: {}, from: ./server/lobby }   # plugin: install the plugin under test (default true)
    arena: {}
  default: lobby                 # where players land; target of server steps without @server
```

### Server folders (`server.from`, `hopper import`)

- Copy (`core/src/server-from.ts`, `copyFileSync` with `COPYFILE_FICLONE`): skips root `logs/ crash-reports/ cache/
  libraries/ versions/ debug/ *backup*/`, root `*.jar *.log *.gz *.zip`, `usercache.json ops.json whitelist.json
  banned-*.json eula.txt version_history.json`, `plugins/*/logs/`, `plugins/.paper-remapped/`, `session.lock`, and
  `playerdata/ stats/ advancements/` in any top-level folder with a `level.dat` (unless `keepPlayerData`).
  `worldArea` drops `r.X.Z.mca` in `region/ entities/ poi/` of `<level-name>`, `_nether`, `_the_end` outside the
  square. Text files mentioning `{{services.` become templates like `files:`.
- Proxy copy skips `logs/ modules/ cache/ libraries/`, root jars, `forwarding.secret`. Velocity: the copied
  `velocity.toml` is the base for `renderVelocityConfig` (keeps `try` when it starts with the default and names only
  known servers; sets `forwarding-secret-file` and `haproxy-protocol = false` when present). BungeeCord: the copied
  `config.yml` becomes `config.base.yml`; `renderBungeeConfig({ base })` keeps its keys, the first listener's
  extra keys, `priorities` (same rule), and per-server `motd`.
- `server.properties`: `BASE_PROPERTIES` < imported (minus `server-port rcon.* query.port`) < `REQUIRED_PROPERTIES`
  (online-mode, white-list, enforce-*, server-ip, rcon/query off, prevent-proxy-connections, idle timeout,
  pause-when-empty) < `versionProperties` < `server.properties` < per-backend `properties`. `bukkit.yml`,
  `spigot.yml`, `config/paper-global.yml`, `paper.yml` are deep-merged; `writeBackendForwarding` merges too.
- `platform: custom`: no download; lock key `custom <version>` with the jar's sha256 (mismatch fails prepare unless
  `--update-lock`); build `custom-<sha12>`; `patchServer` only when the jar has `META-INF/versions.list` or
  `META-INF/download-context`.
- `hopper import` (`cli/src/import.ts`): remote sources via `rsync -a` with the excludes above over
  `ssh -o BatchMode=yes`, else `scp -r`, into a temp folder, then the local copy (keeping root jars and
  `version_history.json` for detection). Detection order: known jar name, `version_history.json` (`MC: x`),
  `versions/`, Paperclip `META-INF/versions.list`; unknown jar -> `platform: custom, jar: from`. Network: proxy
  folder = `velocity.toml` or `config.yml` with `listeners:`; backends matched by folder name, a name segment, or a
  unique `server-port`; default = first of `try`/`priorities`; one version per network (the default server's).
  Writes `failOnPluginErrors: all` and `hopper/tests/imported.yml` or
  `network.yml`.

## 3. Test files

YAML test file (`*.yml`): either one test or `tests: [ ... ]`. A file with `tests:` may also have top-level
`beforeEach:` and `afterEach:` step lists that run around every test. `afterEach` also runs when the test failed.
`beforeAll:` and `afterAll:` run once per file with no players online. A failed `beforeAll` skips the file's tests,
and `afterAll` still runs. Hooks appear in results only when they fail.

```yaml
name: player buys a sword
players: [alice]         # bots that join before the first step (offline-mode usernames, 3-16 chars)
op: [alice]              # optional
permissions:             # optional, applied via harness attachment before steps
  alice: [myshop.buy]
steps:
  - console: eco give alice 100
  - alice: /shop                       # starts with "/": command, else chat
  - expect.window: { player: alice, title: Shop }
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: Purchased }
  - expect.inventory: { player: alice, has: diamond_sword }
```

Every step is a mapping with exactly one key.

Actions (`<player>.<action>`):
`<player>` (chat/command), `.say`, `.command`, `.click {slot | item, button?: left|right|shift}`, `.closeWindow`,
`.hold <item or slot 0-8>`, `.use` (right click held item), `.useOn {at}` (right click block), `.place {at, item?}`,
`.dig {at}`, `.attack <player or entity type>`, `.goto {at}` or `[x,y,z]`, `.look {at}`, `.jump`, `.sneak bool`,
`.sprint bool`, `.drop {item?, all?}`, `.respawn`, `.leave`, `.join`.

Server/control steps: `console: <cmd>`, `wait: 20t | 1.5s`, `tick.freeze`, `tick.unfreeze`, `tick.step: <n>`,
`setBlock: {at, type}`, `fill: {from, to, type}`, `give: {player, item, amount?, name?}`, `teleport: {player, at}`,
`subscribe: [EventName]` (also done implicitly by `expect.event`), `op: name`, `deop: name`.

Coordinates: `[x, y, z]` or `{x, y, z, world?}`.

Expectations. All of them retry until they pass or `timeout` (default from config, overridable per step) runs out.
`expect.chat {player, contains | equals | matches}`, `expect.noChat {player, contains, within?}`,
`expect.actionbar`, `expect.title` (same shape as chat), `expect.window {player, title?, slot?, item?, closed?: true}`,
`expect.inventory {player, has | lacks, count?, name?}`, `expect.block {at, is}`,
`expect.player {name, gamemode?, health?, op?, world?, near?: {at, radius}, online?}`,
`expect.permission {player, node, value?}`, `expect.console {command, contains | matches}`,
`expect.log {contains | matches}`, `expect.event {type, count?, where?: {field: value}}`,
`expect.balance {player, equals | atLeast | atMost}`, `expect.placeholder {player, text, equals | contains}`,
`expect.scoreboard {player, title?, contains?}`, `expect.kicked {player, contains?}`,
`expect.file {path, contains | matches}`, `expect.entity {type, near: {at, radius}, count?}`.
Any expect can take `not: true` (inverts; retried until it holds for the full timeout? no - checked once after `within`, default 1s).

TypeScript test file (`*.test.ts`):

```ts
import { test } from "@hopperci/core/test";
test("player buys a sword", { players: ["alice"] }, async ({ server, alice, expect }) => {
  await server.console("eco give alice 100");
  await alice.command("shop");
  await alice.click({ slot: 13 });
  await expect.chat(alice, { contains: "Purchased" });
});
```

## 4. Results (`RunResult` JSON)

Written to `.hopper/runs/<runId>/result.json` by the CLI. See
`packages/core/src/results.ts` for the TypeScript types; that file is the source of truth.

## 5. Round 2 contracts (shared between tracks)

### Result additions (packages/core/src/results.ts, already added)
`RunResult.coverage`, `CellResult.servers` / `CellResult.services`, `TestResult.attempts` / `flaky` /
`screenshots` / `server`. Screenshot files live in the run dir.

### Agent API (packages/agent)
```ts
export function triageRun(opts: {
  result: RunResult; cellKey: string; testName: string;   // the failure to explain
  serverLog: string;                                       // that cell's server log (tail is fine)
  pluginJar?: string; sourceDir?: string; testsDir?: string;
  onEvent?: (e: AgentEvent) => void; signal?: AbortSignal; model?: string;
}): Promise<{ verdict: "plugin_bug" | "test_bug" | "flaky" | "environment" | "unknown"; summary: string; details: string; fixes: { path: string; content: string }[] }>;

runAgent({ ..., diff?: string })   // with diff: write tests for what the diff changes; goal may be empty
```

### Round 2 additions from the core track (implemented)

Config: see section 2 (`isolation`, `retries`, `screenshots`, `services`, `network`, platform `spigot`).

- Platforms: `paper | folia | purpur | spigot`. Spigot is built once per version with BuildTools (local JDK + git,
  else `eclipse-temurin:<java>-jdk` in Docker) and cached as `<cache>/spigot/spigot-<version>.jar`.
- Flat world: the surface is at y = 4 on every version (1.18+ worlds get 64 stone layers), spawn pinned to 0, 4, 0.
- `{{services.<name>.host}}` / `{{services.<name>.port}}` in any text file under `files:` (and network server/proxy
  `files:`) are filled in at execute time. A placeholder that is a whole quoted YAML/JSON value for `.port` is
  written as a bare number.
- Steps: any server step or expectation takes an `@server` suffix in networks: `console@arena: ...`,
  `setBlock@arena`, `expect.block@lobby`. Player-scoped server steps (`give`, `teleport`, `op`, `permission`,
  `expect.inventory`, `expect.player`, ...) without a suffix go to whichever backend the player is on.
  New expectation `expect.server: { player, is: arena }`. Labels of targeted steps start with `[arena]`.
- Harness ops added: `coverage {reset?}` -> `{commands: [{name, plugin, uses}], events: [{name, plugin, fired}]}`
  (commands from players, the console and the `console` op; events = the plugin's own Event classes).
- Results: `RunResult.coverage`, `CellResult.services` / `servers` (network: one entry per backend with its own
  `metricsSummary`, plus the proxy), `TestResult.attempts` / `flaky` / `screenshots` / `server` are filled.
  In a network `CellResult.logFile` is the default backend's log; others are under `cells/<key>/servers/<name>.log`
  and `cells/<key>/proxy.log`. Service logs: `cells/<key>/services/<name>.log`. Screenshots:
  `cells/<key>/shots/<test-slug>-<step>.png`.
- CLI: `hopper test -c/--config <file>`, `--sandbox`; output adds a coverage line and a flaky line.

#### Bedrock players (round 3)

- hopper.yml `bedrock: true` (single servers only): prepare installs the latest Geyser-Spigot and Floodgate from
  download.geysermc.org (sha256-checked, not pinned in hopper.lock yet) plus ViaVersion when bots don't already
  need it, and writes `plugins/Geyser-Spigot/config.yml` (`transport: both`, `java.auth-type: floodgate`, STUN
  off) and `plugins/floodgate/config.yml` (`username-prefix: ""`). At boot the runner sets `bedrock.port` /
  `webrtc-port` (free ports locally; 19132/19133 on 0.0.0.0 in sandbox mode) and puts the RakNet port on
  `TestContext.bedrockPort`.
- Test files: `players: [alice, bedrock:bob]`; steps use `bob`. Bedrock bots (`packages/core/src/bedrock.ts`,
  bedrock-protocol 3.59 with the pure-JS RakNet backend patched for RakNet 11 + connection cookies) support
  chat/commands, titles, action bar, kicks and forms: `bob.form: { button: <index|text> | values: [...] | close: true }`,
  `expect.form: { player, title?, contains?, button? }`. Movement, slots, blocks, combat and brains throw
  "not supported for Bedrock players".
- Geyser config also sets `advanced.bedrock.validate-bedrock-login: false` (no Xbox accounts). Each bot sends its own
  XUID (from its name), so Floodgate UUIDs differ per bot. The jsp-raknet patch also reorders reliable-ordered
  packets by order index per channel; Geyser's message order differs and AES-CTR decryption needs the real order.
- Geyser fetches `client.discovery.minecraft-services.net` on every Bedrock login, so Bedrock needs network:
  the runner refuses `bedrock: true` in sandbox mode and under `HOPPER_SANDBOX=1`.
- The bedrock-protocol bot module is imported lazily (only when a `bedrock:` player joins); `bedrock-shared.ts`
  holds the dependency-free helpers core imports statically.

### Round 3: restarts, upgrades, fuzz, soak, compat (robustness track)

Config: `compat:` (`popular` | list of presets and `name: [plugin specs]` | `name: { plugins, versions }`). Each set
adds a cell per platform/version with key `<platform>-<version>+<set>`; `CellResult.compat = { set, plugins }`.
Server folders use `_` instead of `+` (Paper refuses `+` in its path). Presets: essentials (modrinth:essentialsx),
luckperms, vault (spigot:34315), placeholderapi, worldguard (worldedit + worldguard), protocollib.

Tests:
- step `restart` / `restart@<server>` / `restart: { rejoin: false }`: `ServerProcess.restart()` keeps ports, appends to
  the log; the HarnessClient reconnects (`retarget(host)` for sandbox IP changes).
- `upgrade: { from: <spec>, steps }`: prepare fetches every `upgrade.from` in YAML tests into `<runDir>/upgrades/<n>.jar`
  (`PreparedRun.upgrades`: spec -> path). The test swaps `plugins/<plugin file>` (current build kept in
  `<serverDir>/.hopper-current/`), restarts, runs `upgrade.steps`, swaps back, restarts, runs `steps`.
- `fuzz:` (+ `invariants:`): `TestResult.findings: [{ kind: exception|kick|watchdog|permission|negative-amount|invariant,
  command, as: op|player, message, output }]`.
- `soak: { cycles, each: join-leave|reload|[steps], players }` + `limits` (heapGrowthMb, leakedPlayers, listenersGrowth,
  tasksGrowth, threadsGrowth, pluginErrors): `TestResult.soak: { cycles, each, samples[{cycle, heapMb, listeners,
  tasks, threads}], heapGrowthMb, leakedPlayers[], limits[] }`.

Harness ops: `gc` -> `{heapUsedMb, heapMaxMb}` (System.gc x3); `pluginStats {plugin}` -> `{listeners, tasks, threads}`;
`leakCheck {minAgeMs?, reset?}` -> `{tracked, leaked: [names]}` (players that quit, still strongly reachable after GC;
tracked with WeakReferences on PlayerQuitEvent); `permissionDefaults {plugin}` -> `[{name, default}]`.

CLI: `hopper fuzz [dir] [--commands a,b] [--exclude c] [--rounds N] [--as op,player] [--invariant "cmd {player} => /re/"]`
(writes a temporary fuzz test and runs `hopper test --tests <tmp>`; any `hopper test` flag passes through);
`hopper test --tests <dir>` overrides the tests folder. The CLI prints a compatibility table and fuzz/soak details.

Compat cells share the platform x version of a normal cell and differ by `compat.set` (key suffix `+<set>`).
