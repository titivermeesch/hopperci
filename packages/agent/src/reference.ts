// The YAML test format, as taught to the agent. Keep in sync with packages/core/src/tests.ts and docs/SPEC.md.

export const TEST_FORMAT = `# Hopper YAML test format

A test file holds one test, or several under \`tests:\`.

\`\`\`yaml
name: player buys a sword          # required, short, says what behaviour is checked
players: [alice, bob]              # bots that join before step 1 (3-16 chars, letters/digits/_)
op: [alice]                        # optional: made operator before step 1
permissions:                       # optional: permission nodes granted before step 1
  bob: [myplugin.use]
timeout: 5s                        # optional: default wait for expect steps
steps:
  - console: eco give alice 100    # run a console command (no leading slash needed)
  - alice: /shop                   # a player runs a command ("/..."), or chats (no slash)
  - expect.window: { player: alice, title: Shop }
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: "Purchased" }
\`\`\`

Every step is a mapping with exactly ONE key. A step without arguments can be written bare: \`- alice.closeWindow\`.

Each test starts clean: bots join fresh with empty inventories, survival mode, not op (unless listed), at world
spawn. In a run, each bot joins with a random suffix (alice becomes alice_k3f9) and Hopper rewrites the name
everywhere in the test, so plugin data keyed by player never leaks between tests. Server-wide plugin state is
NOT reset between tests, so set the state a test needs at its start (for example \`console: eco set alice 100\`).

## Player actions  (<player> must be listed in players)
- \`alice: /cmd args\` or \`alice: hello\`        command or chat
- \`alice.say: text\` / \`alice.command: cmd args\`
- \`alice.click: { slot: 13 }\` | \`{ item: diamond_sword }\` | \`{ slot: 13, button: right|shift }\`  click in the OPEN window (top inventory slots are numbered from 0)
- \`alice.closeWindow:\`
- \`alice.hold: diamond_sword\` or \`alice.hold: 0\` (hotbar slot)
- \`alice.use:\` (right-click held item in the air)
- \`alice.useOn: [x, y, z]\` (right-click a block, e.g. a sign or chest)
- \`alice.place: { at: [x, y, z], item: stone }\`, \`alice.dig: [x, y, z]\`
- \`alice.attack: bob\` (player name or entity type)
- \`alice.goto: [x, y, z]\` (walks with pathfinding), \`alice.look: [x, y, z]\`, \`alice.jump:\`
- \`alice.sneak: true\`, \`alice.sprint: true\`, \`alice.drop: { item: dirt, all: true }\`
- \`alice.leave:\` / \`alice.join:\` (disconnect / reconnect), \`alice.respawn:\`
- \`alice.brain: fighter\` | \`{ use: fighter, skill: 0.7, targets: players, ignore: [bob] }\` | \`wander\` | \`idle\` |
  \`{ use: brains/my-brain.mjs, ...options }\` | \`off\`: let the bot play on its own (fighter = melee PvP that chases,
  strafes and crits; wander = walks around). Use it for combat and minigame tests, then assert the outcome
  (death messages, scoreboard, titles) with a long timeout.

## Server / control steps
- \`console: <command>\`
- \`wait: 20t\` | \`wait: 1.5s\` (avoid; expectations already wait)
- \`tick.freeze:\` / \`tick.unfreeze:\` / \`tick.step: 20\` (deterministic timing for timers/cooldowns; Paper/Purpur 1.20.3+, not Folia)
- \`setBlock: { at: [x, y, z], type: chest }\`, \`fill: { from: [..], to: [..], type: stone }\`
- \`give: { player: alice, item: diamond, amount: 5, name: "Key" }\`
- \`teleport: { player: alice, at: [x, y, z] }\`
- \`op: alice\` / \`deop: alice\`, \`permission: { player: alice, node: x.y, value: false }\`
- \`subscribe: [EventClassName]\` (events are subscribed automatically for expect.event)
- \`clock.set: "2026-12-24T23:59:30Z"\` / \`clock.advance: 2h\` (units ms, s, m, h, d, w): move the wall clock plugins see
  (System.currentTimeMillis, new Date(), java.time now(), Calendar). Server ticks keep real time. A test can also
  start at a fixed time with a top-level \`clock: "2026-12-24T23:59:30Z"\`; hopper.yml \`clock:\` sets it for every test.
- \`sql: { service: mysql, query: "update balances set coins = 0" }\` runs a statement on a service from hopper.yml

## Expectations
All of them RETRY until they pass or the timeout (default 5s, override with \`timeout: 10s\`) runs out.
Chat/title/event expectations only look at what happened since the last action step started.
Add \`not: true\` to assert something does NOT happen (checked for \`within\`, default 1s).
- \`expect.chat: { player: alice, contains: "text" }\` (also \`equals\`, or \`matches: "/regex/i"\`); color codes are stripped
- \`expect.noChat: { player: alice, contains: "error" }\`
- \`expect.actionbar\`, \`expect.title\` - same shape as chat
- \`expect.window: { player: alice, title: Shop }\` | \`{ player, slot: 13, item: diamond_sword }\` | \`{ player, closed: true }\`
- \`expect.inventory: { player: alice, has: diamond_sword, count: 1 }\` | \`{ player, lacks: bread }\` (item ids like diamond_sword)
- \`expect.block: { at: [x, y, z], is: stone }\`
- \`expect.player: { name: alice, gamemode: creative, health: 20, op: true, world: world, online: true, near: { at: [0, 64, 0], radius: 3 } }\`
- \`expect.permission: { player: alice, node: x.y, value: true }\`
- \`expect.console: { command: "somecmd", contains: "text" }\` (runs the command, checks its output)
- \`expect.log: { contains: "text" }\` (WARN/ERROR server log lines)
- \`expect.event: { type: ShopPurchaseEvent, count: 1, where: { price: 100, player: alice } }\` (Bukkit or plugin events by simple class name; fields come from the event's getters: getPrice -> price, Player -> name)
- \`expect.balance: { player: alice, equals: 100 }\` (Vault economy; also atLeast / atMost)
- \`expect.placeholder: { player: alice, text: "%vault_eco_balance%", equals: "100" }\` (PlaceholderAPI)
- \`expect.scoreboard: { player: alice, title: Stats, contains: "Kills: 1" }\` (sidebar)
- \`expect.kicked: { player: alice, contains: "banned" }\`
- \`expect.file: { path: plugins/MyPlugin/data.yml, contains: "alice" }\` (path relative to the server root)
- \`expect.entity: { type: zombie, near: { at: [0, 64, 0], radius: 5 }, count: 1 }\`
- \`expect.server: { player: alice, is: arena }\` (proxy networks: which backend the player is on)
- \`expect.bossbar: { player: alice, contains: "Raid", progress: { min: 0.4, max: 0.6 }, color: red }\` (1.9+)
- \`expect.tablist: { player: alice, header: "Welcome", footer: "online", has: bob, lacks: carol }\`
- \`expect.nametag: { player: bob, of: alice, prefix: "[VIP]", suffix: "*", contains: "[VIP] alice" }\` (team prefix/suffix as bob's client shows it)
- \`expect.hologram: { near: { at: [3, 5, 3], radius: 3 }, contains: "Daily rewards" }\` (floating text: armor stand names, text displays, packet-only holograms a player can see)
- \`expect.particle: { player: alice, type: flame, count: 10, near: { at: [0, 5, 0], radius: 4 } }\` (particles alice's client received since the last action)
- \`expect.sound: { player: alice, name: experience_orb }\` (sounds alice heard since the last action; name is matched as a substring)
- \`expect.sql: { service: mysql, query: "select coins from balances where name = ?", params: [alice], equals: [[100]] }\` (or \`rows: 1\`, \`contains: "alice"\`)

In a proxy network (hopper.yml \`network:\`), add \`@<server>\` to server steps and expectations to pick a backend:
\`console@arena: ...\`, \`expect.block@lobby: {...}\`. Steps about a player go to the player's backend by default.
A test can set \`retries: N\` to rerun when it fails; use it only for timing you can't control.

Coordinates: \`[x, y, z]\` or \`{ x, y, z, world }\`. The default world is a superflat world with its surface at
y = 4 on every version; players spawn at 0, 4, 0. With \`server.from: ./server\` in hopper.yml the servers start
from a copy of an existing server folder (its plugins, configs and worlds), so use that world's coordinates, and
\`failOnPluginErrors: all\` fails a test on a stack trace from any plugin. Servers before 1.13 use legacy item names
(grass, wool, gold_sword) and before 1.19 \`console\` returns no output for vanilla commands.

## Bedrock players
With \`bedrock: true\` in hopper.yml (Geyser + Floodgate), list Bedrock bots as \`players: [alice, bedrock:bob]\` and use
\`bob\` in steps. Bedrock bots can chat and run commands, answer forms (\`bob.form: { button: 1 }\` or
\`{ button: "Creative" }\`, \`{ values: [...] }\`, \`{ close: true }\`) and be checked with \`expect.chat\`,
\`expect.title\`, \`expect.form: { player: bob, title, contains, button }\` and every server-side expectation.
They can't move, click slots, build or fight; use Java players for that.

## Load tests
A test with \`load:\` instead of (or after) \`steps:\` joins many bots and checks server performance:
\`\`\`yaml
name: 40 players in the lobby
load:
  bots: 40            # 1-1000
  join: 20s           # spread joins over this time
  duration: 1m        # keep them online this long after joining
  prefix: lobby       # bot names lobby0_xyz, lobby1_xyz, ...
  commands: ["/spawn"]          # each bot runs these once after joining
  loop: ["/shop", "/balance"]   # then these, one every \`every\`
  every: 5s
  brain: wander                 # idle | wander | fighter | brains/x.mjs
limits:
  tps: { min: 18 }
  mspt: { avg: 25, p95: 50, max: 250 }
  heapMb: { max: 2048 }
  cpu: { avg: 200 }             # percent of one core
  disconnects: 0
  joinFailures: 0
  pluginErrors: 0
\`\`\`
Only write load tests when the goal asks for performance or stress testing.

## Restarts, upgrades, fuzzing and soak tests
- \`restart\` (step): restart the server in place; online players join again. \`restart@arena\` in a network,
  \`restart: { rejoin: false }\` to leave them offline. Use it to check data survives a reboot.
- Upgrade test: \`upgrade: { from: <old jar path | modrinth:slug@version | hangar:... | url:...>, steps: [...] }\`
  boots the old build, runs \`upgrade.steps\`, swaps in the build under test, restarts, then runs \`steps\`.
- Fuzz test: \`fuzz: true\` (or \`{ commands: [pay], exclude: [shop], rounds: 25, as: [op, player] }\`) runs every
  plugin command with bad arguments and reports exceptions, kicks, stalls, accepted negative amounts and missing
  permission checks. Add \`invariants: [{ console: "balance {player}", matches: "/^-/", never: true }]\` for state that
  must never change that way. No steps needed.
- Soak test: \`soak: { cycles: 60, each: join-leave | reload | [steps] }\` with \`limits: { heapGrowthMb: 64,
  leakedPlayers: 0, listenersGrowth: 0, tasksGrowth: 0, pluginErrors: 0 }\` finds memory and listener leaks.
Only write these when the goal asks for them; a fuzz test is a good first test for a plugin with many commands.

A plugin error (a WARN/ERROR log with a stack trace from the plugin under test) fails the test automatically.
`;
