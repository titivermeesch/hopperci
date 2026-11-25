---
sidebar_position: 11
title: Imported server
---

# Imported server

A Paper 1.21.4 survival server with eight plugins (EssentialsX, LuckPerms, WorldEdit, WorldGuard, PlaceholderAPI,
ProtocolLib, ViaVersion and ViaBackwards), with LuckPerms storing ranks in MySQL. You import it, give LuckPerms a
test database and add a test for a rank.

This example has no folder in the repository, since it starts from your own server. Every output on this page
comes from a real run.

## What it shows

- `hopper import` on a server folder, and what it warns about
- A MySQL `services:` container in place of the production database
- A rank test with LuckPerms and EssentialsX

## Import

```bash
mkdir survival-tests && cd survival-tests
hopper import /srv/minecraft/survival
```

```text
  copied /srv/minecraft/survival to ./server: 136 files, 121 MB in 0.1s
  survival   paper 1.21.4  (jar name paper-1.21.4-232.jar)

  ! 1 file looks like it holds passwords, tokens or keys. Values are not shown.
    server/plugins/LuckPerms/config.yml  password
    Replace them with test values before you commit the folder, or add the folder to .gitignore.

  ! 1 database setting points at a server that will not exist during tests:
    server/plugins/LuckPerms/config.yml  data.address = db.internal:3306
    Start a database next to the test server and point these settings at it, e.g.:
      services:
        mysql:
          image: mysql:8.4
          ...

  wrote hopper.yml and hopper/tests/
  run hopper test
```

The copy in `./server` has the plugins, their configs and the three worlds. Logs, the player lists, `ops.json`
and player data stayed behind.

## Point LuckPerms at a test database

Add the service the import suggested to `hopper.yml`:

```yaml title="hopper.yml"
name: survival
server:
  platform: paper
  version: "1.21.4"
  memory: 2G
  from: ./server
services:
  mysql:
    image: mysql:8.4
    env: { MYSQL_ROOT_PASSWORD: hopper, MYSQL_DATABASE: survival }
    port: 3306
    ready: "ready for connections.*port: 3306"
failOnPluginErrors: all
tests: hopper/tests
```

Then replace the production values in the copied LuckPerms config. Hopper fills in the placeholders when it
prepares the server:

```yaml title="server/plugins/LuckPerms/config.yml"
storage-method: mysql
data:
  address: "{{services.mysql.host}}:{{services.mysql.port}}"
  database: survival
  username: root
  password: hopper
```

This also replaces the production password the import warned about.

## Tests

The import wrote `hopper/tests/imported.yml`:

```yaml title="hopper/tests/imported.yml"
tests:
  - name: a player joins and lands near spawn
    players: [alice]
    steps:
      - expect.player:
          name: alice
          online: true
          near:
            at: [0, 85, 0]
            radius: 32
  - name: /version answers
    steps:
      - expect.console: {command: version, contains: "1.21.4"}
  - name: the imported plugins are enabled
    steps:
      - expect.console: {command: plugins, contains: Essentials}
      - expect.console: {command: plugins, contains: LuckPerms}
      # one line per plugin
```

Hopper read the spawn point from the world's `level.dat`. Add a test for a rank:

```yaml title="hopper/tests/ranks.yml"
tests:
  - name: a vip can set a home, a guest cannot
    players: [alice, bob]
    steps:
      - console: lp creategroup vip
      - console: lp group vip permission set essentials.sethome true
      - console: lp user alice parent add vip
      - expect.permission: { player: alice, node: essentials.sethome }
      - alice: /sethome base
      - expect.chat: { player: alice, contains: "Home set" }
      - bob: /sethome base
      - expect.chat: { player: bob, contains: "do not have access" }
```

Two details in this test:

- LuckPerms saves changes from console commands in the background, so `/sethome` can run before alice has the
  permission. `expect.permission` waits until she has it.
- Hopper renames players per test (`alice` joins as `alice_k3f9`) and rewrites the name in every step. Give
  groups names that differ from your players' names, or Hopper renames the group too. See
  [Unique names](../guides/players.md#unique-names).

## Result

```text
hopper  survival

  paper 1.21.4  booting
    booted in 31.3s
    ■ a player joins and lands near spawn                2.3s
    ■ /version answers                                   0.5s
    ■ the imported plugins are enabled                   0.6s
    ■ a vip can set a home, a guest cannot               1.7s

  ■ 4 passed  38.9s
```

To try your next Paper version, list it next to the current one: `version: ["1.21.4", "1.21.8"]`. Hopper runs
every test on both. See [Testing a whole server](../guides/whole-server.md) for the copy rules, big worlds and
custom server jars.
