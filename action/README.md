# Hopper GitHub Action

Runs [Hopper](https://titivermeesch.github.io/hopperci) end-to-end tests for a Minecraft plugin: real Paper, Purpur or Folia
servers, bot players, the version matrix from your `hopper.yml`.

## Usage

```yaml
name: e2e
on: [push, pull_request]
jobs:
  hopper:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with: { distribution: temurin, java-version: 21 }
      - run: ./gradlew shadowJar
      - uses: titivermeesch/hopper-action@v1
        with:
          args: --no-build
```

The action installs JDK 8, 11, 17, 21 and 25 so every server version in your matrix gets the Java it needs, and
uploads `.hopper/runs` as the `hopper-results` artifact.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `directory` | `.` | folder with `hopper.yml` |
| `args` | | extra `hopper test` arguments, e.g. `--version 1.21.4` |

The job fails when a test fails.

## License

MIT
