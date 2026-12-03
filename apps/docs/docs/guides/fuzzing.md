---
title: Fuzzing
---

# Fuzzing

A fuzz test runs every command your plugin declares with edge-case and malformed arguments, the kind players type
by accident. You write no expectations: Hopper reports what broke.

```bash
hopper fuzz
```

```text
  fuzz plugin commands (paper-1.21.4): 3 findings
    ■ exception        /balance @p as op
      Command exception: /balance @p / Caused by: java.lang.NullPointerException: Cannot invoke "org.bukkit.entity.Player.getName()"
    ■ negative-amount  /pay fz_tg_rso -1 as op
      accepted a negative amount and answered "[Shop] You paid fz_tg_rso -1 coins."
    ■ negative-amount  /eco give fz_tg_rso -1 as op
      accepted a negative amount and answered "[Shop] fz_tg_rso now has -83 coins."
```

With no test files, that run found the two bugs planted in `examples/shop-plugin` and one more that wasn't
planted.

## What Hopper tries

Hopper reads each command's `usage` from plugin.yml (`/eco <give|take|set> <player> <amount>`) and asks the
server for tab completions to discover subcommands. For each argument it tries values like these:

| Argument looks like | Values |
|---|---|
| a choice (`give\|take\|set`) | every option, and one that does not exist |
| a player | an online player, the sender, a player who left, a name nobody has, `@a`, `@p`, empty |
| an amount or number | `-1`, `-50`, `0`, `-0`, `1.5`, `NaN`, `2147483648`, a 20-digit number, `1e309`, `abc` |
| an item | an unknown item, `minecraft:air`, `stone:9999` |
| text | 300 characters, color codes, unicode, `../../../etc/passwd`, `%s%n`, `${jndi:...}`, SQL quotes |

It also sends each command with no arguments, too few and too many. Every argument set runs twice: as an
operator and as a player with no permissions.

## What counts as a finding

| Finding | When |
|---|---|
| `exception` | your plugin logged a stack trace |
| `kick` | the server disconnected the player (spam kicks excluded) |
| `watchdog` | the main thread stalled for 10 seconds |
| `negative-amount` | an argument named like an amount got a negative number and the reply did not look like an error |
| `permission` | a player without permissions got the same successful answer as an operator, for a command or subcommand guarded by a permission in plugin.yml |
| `invariant` | one of your `invariants` matched (see below) |

Each finding becomes a failed step with the exact command, so you can paste it into a test.

## In a test file

```yaml title="hopper/tests/fuzz.yml"
name: fuzz the economy commands
fuzz:
  commands: [pay, eco]      # default: every command of the plugin under test
  exclude: [shop]
  rounds: 40                # argument sets per command, default 25
  as: [op, player]          # default both
invariants:
  - { console: "balance {player}", matches: "/-\\d/", never: true }
```

An invariant runs a console command after every fuzzed command, for each fuzz player (`{player}`), and fails when
the output matches (`never: true`, the default) or stops matching (`never: false`). Use it for state your plugin
must protect: balances never negative, a region never unprotected.

`hopper fuzz` takes `--commands pay,eco`, `--exclude shop`, `--rounds 40`, `--as op` and
`--invariant "balance {player} => /^-/"`, plus every `hopper test` flag (`--version`, `--sandbox`, ...).

## Time

Spigot kicks players that send more than about one command per second, so Hopper paces each fuzz player to that.
Five commands with 25 argument sets take about a minute per server version.
