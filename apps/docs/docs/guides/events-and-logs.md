---
sidebar_position: 5
title: Events and logs
---

# Events and logs

## Bukkit and plugin events

`expect.event` checks that an event fired. Use the class's simple name. Hopper finds Bukkit events and your
plugin's own events by scanning the loaded plugin jars.

```yaml
- alice.click: { slot: 13 }
- expect.event: { type: ShopPurchaseEvent, where: { item: diamond_sword, price: 100 } }
```

Hopper reads event fields from the event's public getters: `getPrice()` becomes `price`, `isCancelled()` becomes
`cancelled`. It converts values to plain text: players and entities become their name, items their type, enums
their lowercase name, locations `world x y z`.

| Argument | Meaning |
|---|---|
| `type` | class name: `PlayerJoinEvent`, `ShopPurchaseEvent`, or a full name |
| `count` | exact number of matching events since the last action |
| `where` | field values that must match (case-insensitive) |

Hopper subscribes to the event when the test starts if the test file mentions it in an `expect.event` step. In
TypeScript tests, list the events in `options.events`.

## Plugin errors

Hopper watches the server log through the harness. When your plugin logs a warning or error **with a stack
trace** during a test, the test fails:

```text
■ balance of an offline player
  ExampleShop logged 1 error: Unhandled exception executing command 'balance' in plugin ExampleShop v1.0.0
  java.lang.NullPointerException: Cannot invoke "org.bukkit.entity.Player.getName()" because "target" is null
```

Hopper attributes an error to your plugin when your plugin's package shows up in the stack trace or the log
comes from your plugin's logger. Errors from other plugins show up in the report but don't fail tests.

Turn this off with `failOnPluginErrors: false` in hopper.yml. To ignore specific noise, list regular expressions
under `ignoreLogs`:

```yaml title="hopper.yml"
ignoreLogs:
  - "Could not check for updates"
  - "BisectHosting"
```

## `expect.log`

Check for a log line yourself. It matches warnings and errors only:

```yaml
- console: myplugin reload
- expect.log: { contains: "Invalid value for 'max-homes'" }
```

## Watchdog stalls

Paper's watchdog prints "The server has not responded for 10 seconds" when the main thread hangs. Hopper fails
the running test when that happens and lists the stall in the report. The common cause is a blocking database call or
file write on the main thread. Turn it off with `failOnWatchdog: false`.
