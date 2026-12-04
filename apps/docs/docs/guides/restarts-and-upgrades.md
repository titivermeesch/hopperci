---
title: Restarts and upgrades
---

# Restarts and upgrades

## The `restart` step

`restart` stops the server and starts it again in the same folder. Players that were online join again. Use it
to check that your plugin saves and loads its data:

```yaml
name: balances survive a restart
players: [bob]
steps:
  - console: eco set bob 42
  - restart
  - expect.console: { command: "balance bob", contains: "bob has 42 coins" }
```

| Form | Does |
|---|---|
| `restart` | restart the server (in a proxy network: the default backend) |
| `restart@arena` | restart one backend |
| `restart: { rejoin: false }` | leave players offline and bring them back with `alice.join` |

A restart takes as long as a boot, 5 to 20 seconds.

## Upgrade tests

Plugin updates break servers when the new version can't read the old version's data or config. An upgrade test
starts the server with an older build, runs some steps, swaps in the build you are testing, restarts, and runs the
test's own steps:

```yaml title="hopper/tests/upgrade.yml"
name: balances survive the upgrade from 0.9
players: [alice]
upgrade:
  from: hopper/upgrade/ExampleShop-0.9.0.jar
  steps:
    - console: eco set alice 75
    - expect.file: { path: plugins/ExampleShop/coins.yml, contains: "alice: 75" }
steps:
  - expect.console: { command: "balance alice", contains: "alice has 75 coins" }
  - expect.file: { path: plugins/ExampleShop/coins.yml.migrated, contains: "alice" }
```

`upgrade.from` takes the same specs as [dependencies](../config/dependencies.md): a jar in your repository,
`url:`, `modrinth:<slug>@<version>`, `hangar:<owner>/<slug>@<version>` or `spigot:<id>@<versionId>`. Hopper fetches
it when it prepares the run. For a plugin on Modrinth, the previous release is a one-liner:

```yaml
upgrade:
  from: modrinth:myplugin@2.3.1
```

Hopper keeps the old build's data folder as it is and swaps only the jar, the same way a server owner updates. When
the test ends, Hopper puts the build under test back in place, even if a step failed.

The example in `examples/shop-plugin` passes with the migration in `Balances.java`. With the migration removed,
the same test fails on the balance check.
