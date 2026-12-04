---
sidebar_position: 10
title: Bedrock players
---

# Bedrock players

Servers with Geyser let Bedrock Edition players (phones, consoles, Windows) join a Java server. Hopper can put
Bedrock bots next to Java bots in the same test, so you can check what crossplay players see, including forms.

```yaml title="hopper.yml"
server:
  platform: paper
  version: "1.21.4"
bedrock: true
```

```yaml title="hopper/tests/bedrock.yml"
tests:
  - name: Java and Bedrock players chat with each other
    players: [alice, bedrock:bob]
    steps:
      - alice: hello from java
      - expect.chat: { player: bob, contains: "hello from java" }
      - bob: hello from bedrock
      - expect.chat: { player: alice, contains: "hello from bedrock" }

  - name: a Bedrock player picks a button in a form
    players: [bedrock:bob]
    steps:
      - bob: /menu
      - expect.form: { player: bob, title: Main menu, button: Creative }
      - bob.form: { button: Creative }
      - expect.chat: { player: bob, contains: "You picked Creative." }
```

## What `bedrock: true` does

Hopper installs the latest Geyser and Floodgate on the server and configures them for tests:

- Geyser listens for Bedrock players on a free local port (RakNet). Hopper turns off Geyser's Xbox account check,
  so the bots join without Microsoft accounts. Geyser only listens on 127.0.0.1, so nothing outside your machine can
  use that.
- Floodgate's name prefix is empty, so a Bedrock player called `bob` is `bob` on the Java side too. Server steps
  and expectations (`give`, `expect.inventory`, `op`) work with the same name.
- Geyser follows the newest Java version, so Hopper adds ViaVersion when the server runs an older one.

Write `bedrock:` in front of a name in `players:` to make that player a Bedrock bot. In the steps, use the name
without the prefix. Bedrock bots get the same random suffix as Java bots (see
[Players](./players.md#unique-names)).

## What Bedrock bots can do

| Step | Bedrock bots |
|---|---|
| `bob: /cmd`, `bob: text`, `bob.say`, `bob.command` | yes |
| `bob.form: { button: 1 }` or `{ button: "Creative" }` | answers the newest open form. A modal form takes button 0 (yes) or 1 (no) |
| `bob.form: { values: [...] }` | answers a custom form with its values in order |
| `bob.form: { close: true }`, `bob.closeWindow` | closes the open form |
| `bob.leave`, `bob.join` | yes |
| `expect.chat`, `expect.actionbar`, `expect.title`, `expect.kicked` | yes |
| `expect.form: { player, title?, contains?, button? }` | a form arrived since the last action. `contains` matches the text and buttons |
| server-side checks (`expect.inventory`, `expect.player`, `expect.permission`, ...) | yes, through the harness |
| movement, clicking inventory slots, placing, digging, attacking, brains | not yet, use a Java bot for these |

Forms are how Bedrock players see menus that Java players get as chest GUIs. Plugins send them through the
Floodgate or Geyser API.

## Limits

- Single servers only. On a proxy network Geyser belongs on the proxy, and Hopper does not set that up yet.
- **Needs internet access.** For every Bedrock login, Geyser fetches Mojang's login keys from
  `client.discovery.minecraft-services.net`. Bedrock tests can't run with `--sandbox`, which has no network. Hopper stops with that message instead of timing out. `hopper doctor` checks the address.
- Hopper uses the newest Geyser and Floodgate builds. It does not pin them in `hopper.lock` yet.
- Each Bedrock bot gets its own Floodgate UUID, derived from its name.
