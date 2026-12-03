---
sidebar_position: 20
title: Testing a whole server
---

# Testing a whole server

Hopper can run your whole server: every plugin, its configs, your worlds and your database. You test what players
do on it before you change the live one. `hopper import` sets it up from a server folder. For a worked run, see
the [Imported server](../examples/imported-server.md) example.

Use it to:

- **Rehearse an upgrade.** Run the same tests on the Paper version you use now and the one you want to move to.
- **Check plugin updates.** Swap one jar and run the suite to see what breaks before your players do.
- **Guard the important flows.** Joining, `/spawn`, the shop, a minigame queue, what each rank can and can't do.
- **Load test the server.** Fifty bots on your real setup, with TPS, tick time and memory limits.
- **Test a network.** A lobby and game servers behind Velocity or BungeeCord, with bots switching between them.

## Import a server folder

`hopper import` copies an existing server and writes a `hopper.yml` and starter tests for it:

```bash
hopper import /srv/minecraft/survival
hopper import admin@play.example.net:/srv/minecraft/survival   # over SSH, with rsync (scp when rsync is missing)
```

It copies the folder to `./server` (`--out` picks another folder), leaves out what a test server doesn't need
(see [What Hopper copies](#what-hopper-copies)), and prints what it found:

```text
  copied /srv/minecraft/survival to ./server: 412 files, 380 MB in 2.1s
  survival   paper 1.21.4  (jar name paper-1.21.4-232.jar)

  ! 1 file looks like it holds passwords, tokens or keys. Values are not shown.
    server/plugins/LuckPerms/config.yml  password

  ! 1 database setting points at a server that will not exist during tests:
    server/plugins/LuckPerms/config.yml  data.address = db.internal:3306

  ! 1 plugin may stop test bots:
    server/plugins/AuthMe.jar  AuthMe asks every player to /register and /login
```

```yaml title="hopper.yml (written by hopper import)"
name: survival
server:
  platform: paper
  version: "1.21.4"
  memory: 2G
  from: ./server
failOnPluginErrors: all
tests: hopper/tests
```

Hopper reads the platform and version from the server jar's name, `version_history.json` or the `versions/`
folder. Change `server.version`, or list several, to test an upgrade. The starter tests in
`hopper/tests/imported.yml` check that a player joins and lands near the world spawn, that `/version` answers and
that `/plugins` lists every imported plugin.

The import warns about three things and never prints a secret's value:

- **Files with passwords, tokens or keys.** Replace them with test values before you commit the folder, or keep
  the folder out of git.
- **Database settings.** A plugin that talks to MySQL, PostgreSQL, Redis or MongoDB will find nothing at its
  production address. Start the database as a [service](../config/services.md) and write
  `{{services.mysql.host}}` and `{{services.mysql.port}}` into the copied config; Hopper fills those in under
  `server.from` too.
- **Plugins that stop bots.** See [Bots and protective plugins](#bots-and-protective-plugins).

For a proxy network, point `hopper import` at the folder that holds the proxy and its servers, or name each one;
see [Importing a network](../config/networks.md#importing-a-network).

## `server.from`

`server.from` makes an existing server folder the base of every test server. Hopper copies it, then adds the
test harness, `plugin:`, `plugins:` and `files:` on top:

```yaml title="hopper.yml"
server:
  platform: paper
  version: ["1.21.4", "1.21.8"]      # the version you run and the one you want to move to
  memory: 3G
  from: ./server
  exclude: ["plugins/AuthMe*", "plugins/dynmap/web"]
  worldArea: { center: [0, 0], radius: 1000 }
plugin: build/libs/MyShop.jar        # optional: the plugin you are working on, replacing the copy in ./server
services:
  mysql:
    image: mysql:8.4
    env: { MYSQL_ROOT_PASSWORD: hopper, MYSQL_DATABASE: survival }
    port: 3306
    ready: "ready for connections.*port: 3306"
tests: hopper/tests
```

| Field | Meaning |
|---|---|
| `server.from` | The server folder, inside the project. |
| `server.exclude` | Extra paths to leave out, as globs relative to the server folder. A pattern without `/` matches a name anywhere. |
| `server.keepPlayerData` | `true` copies `playerdata/`, `stats/` and `advancements/`. Off by default. |
| `server.worldArea` | Copy only the region files around a point. See [Big worlds](#big-worlds). |
| `server.jar` | A server jar to run instead of a downloaded one. See [Custom server jars](#custom-server-jars). |

### What Hopper copies

Hopper copies plugin jars and their config folders, `bukkit.yml`, `spigot.yml`, `config/` and the other config
files, and the worlds (`level-name`, its `_nether` and `_the_end`, and any other folder with a `level.dat`). It
leaves out:

- `logs/`, `crash-reports/`, `cache/`, `libraries/`, `versions/` and folders with "backup" in the name
- jars in the root folder (the server jar), `*.log`, `*.gz` and `*.zip` files there
- `usercache.json`, `ops.json`, `whitelist.json`, `banned-players.json`, `banned-ips.json`
- `plugins/*/logs/` and `plugins/.paper-remapped/`
- `playerdata/`, `stats/` and `advancements/` in every world, unless `keepPlayerData: true`
- whatever matches `server.exclude`

Hopper keeps your `server.properties` and forces these values so bots can join and nothing reaches the outside:
`online-mode=false`, `white-list=false`, `enforce-whitelist=false`, `enforce-secure-profile=false`,
`server-ip=127.0.0.1`, `enable-rcon=false`, `enable-query=false`, `prevent-proxy-connections=false`,
`player-idle-timeout=0` and `pause-when-empty-seconds=-1`. Hopper picks the port. `server.properties` in
hopper.yml still wins over all of it. In `bukkit.yml` Hopper sets `connection-throttle: -1`; in `spigot.yml` and
`config/paper-global.yml` it turns proxy forwarding off, unless the server runs behind a test proxy.

Set `server.world: flat` (or `void`, `normal`) to start from a fresh world and skip the copied ones.

### Custom server jars

To test on your own fork, or on the exact jar you run in production, give Hopper the jar:

```yaml
server:
  platform: custom
  version: "1.21.4"        # the Minecraft version the jar runs; bots speak it
  jar: ./server/myfork.jar # or `from` for the jar in the server.from folder
```

Hopper doesn't download anything for `custom`. It records the jar's sha256 in `hopper.lock` and stops when the jar
changes; run `hopper test --update-lock` after you replace it on purpose. Hopper patches a Paperclip jar once
before the run, like a downloaded Paper jar.

`hopper import` writes `platform: custom` and `jar: from` when the root jar isn't one it knows.

### Big worlds

Hopper copies the worlds for every server in the matrix. On filesystems with copy-on-write (Btrfs, XFS, APFS) the
copy shares blocks with the original and takes no extra space. Elsewhere, copy less:

```yaml
server:
  from: ./server
  worldArea: { center: [0, 0], radius: 1000 }     # blocks around the point, in every dimension
```

or per dimension:

```yaml
server:
  worldArea:
    overworld: { center: [0, 0], radius: 1500 }
    nether: { center: [0, 0], radius: 200 }
```

Hopper copies the region files (`region/`, `entities/` and `poi/`) that overlap the square, plus `level.dat` and
the other small files. Chunks outside it generate fresh if a bot walks there.

## Tests for a server

```yaml title="hopper/tests/basics.yml"
tests:
  - name: a new player lands at spawn
    players: [alice]
    steps:
      - expect.player: { name: alice, near: { at: [0, 64, 0], radius: 5 } }

  - name: members can use the shop, guests cannot
    players: [alice, bob]
    steps:
      - console: lp user alice parent set member
      - expect.permission: { player: alice, node: shop.use }
      - alice: /shop
      - expect.window: { player: alice, title: Shop }
      - bob: /shop
      - expect.chat: { player: bob, contains: "no permission" }

  - name: the economy works end to end
    players: [alice, bob]
    steps:
      - console: eco set alice 100
      - alice: /pay bob 25
      - expect.balance: { player: bob, equals: 25 }
```

LuckPerms saves console changes in the background, so the `expect.permission` step waits until alice has the
node before she runs `/shop`. Name groups differently from players: Hopper rewrites player names in every step
(see [Unique names](./players.md#unique-names)), and `lp user member parent set member` would rename the group
too.

Add a [load test](./performance.md) with your typical player count, and a [soak test](./soak-tests.md) if you
restart less than once a day.

## Bots and protective plugins

Anti-cheat, login and anti-bot plugins can stop test bots:

- **Anti-cheat** may flag pathfinding or fast clicks. Give the test players the anti-cheat's bypass permission
  under `permissions:`, or disable checks in a test copy of its config under `files:`.
- **Login and captcha plugins** (AuthMe, nLogin, LibreLogin, JPremium) stop bots at login. Turn them off in the
  test config, or leave them out with `server.exclude: ["plugins/AuthMe*"]`.
- **Anti-bot and connection limiters** (Sonar, EpicGuard, BotSentry) may refuse many joins from one address.
  Raise their limits in the test config, or exclude them.

## Real data

A copy of your live world, configs or database can contain player names, IP addresses and chat logs. Hopper
leaves player data and logs out of the copy by default. Use a trimmed test world and a fresh database where you
can, and keep the imported folder out of a public repository.

## Errors from every plugin

Without `plugin:`, `failOnPluginErrors` defaults to `all`: a stack trace logged by any plugin, or by the server,
fails the running test, and the error names the plugin. Set `failOnPluginErrors: true` to fail only on the plugin
under test, and add lines you can't fix to `ignoreLogs`. Paper's watchdog fails the running test either way (see
`failOnWatchdog`).
