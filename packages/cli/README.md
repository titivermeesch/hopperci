# hopperci

End-to-end tests for Minecraft server plugins. Hopper boots a real server with your plugin,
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

Hopper is only tested on Linux for now. On Windows, WSL2 is the closest match.

Needs Node 22 or newer and Docker, or the JDK your server versions use.

| Command | Does |
|---|---|
| `hopper init` | create hopper.yml and a smoke test |
| `hopper test` | run the tests on every server version in hopper.yml |
| `hopper generate "<goal>"` | let the agent write tests (needs `ANTHROPIC_API_KEY`) |
| `hopper record [name]` | record a test while you play on the test server |
| `hopper import <folder>` | copy an existing server and write hopper.yml and starter tests |
| `hopper fuzz` | run every plugin command with bad arguments |
| `hopper triage` | let the agent explain a failed test (needs `ANTHROPIC_API_KEY`) |
| `hopper report` | render the HTML or JUnit report of a finished run |
| `hopper doctor` | check Java, Docker, the camera tools and keys |
| `hopper camera login` | sign in the account that takes in-game screenshots and video |
| `hopper telemetry` | show or change crash reports and usage counts |

Documentation: https://titivermeesch.github.io/hopperci
