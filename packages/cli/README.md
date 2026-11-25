# hopperci

End-to-end tests for Minecraft server plugins. Hopper boots a real Paper, Purpur or Folia server with your plugin,
connects bot players, runs your scenarios and shows you what each player saw.

```bash
npm install -g hopperci
cd my-plugin
hopper init       # writes hopper.yml and a first test
hopper test       # builds the plugin, boots the server, runs the tests
```

```yaml
# hopper/tests/buy-sword.yml
name: player buys a diamond sword
players: [alice]
steps:
  - console: eco set alice 150
  - alice: /shop
  - alice.click: { slot: 13 }
  - expect.chat: { player: alice, contains: "Purchased Diamond Sword" }
  - expect.inventory: { player: alice, has: diamond_sword }
```

Needs Node 20 and Docker, or the JDK your server versions use.

| Command | Does |
|---|---|
| `hopper init` | create hopper.yml and a smoke test |
| `hopper test` | run the tests on every server version in hopper.yml |
| `hopper generate "<goal>"` | let the agent write tests (needs `ANTHROPIC_API_KEY`) |

Documentation: https://titivermeesch.github.io/hopperci
