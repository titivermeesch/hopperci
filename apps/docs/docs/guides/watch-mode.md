---
title: Watch mode
---

# Watch mode

`hopper test --watch` keeps the test server running while you work. Save a test file and Hopper reruns that file
in a second or two. Build a new jar and Hopper restarts the server with it and reruns everything.

```bash
hopper test --watch
```

```text
hopper watch  ExampleShop
  paper-1.21.4 ready in 50.0s

  all tests  13:59:40
    ■ player buys a diamond sword                      3.6s
    ■ buying without enough coins is refused           1.4s

  1 changed file  13:59:49
    ■ player buys a diamond sword                      1.1s

  restarted with ExampleShop.jar in 30.6s (first boot took 50.0s)
```

The bottom line shows what Hopper watches and the last results. Press `r` to rerun every test and `q` or Ctrl+C
to stop. Hopper stops the servers before it exits.

## What triggers what

| You change | Hopper |
|---|---|
| a test file (`.yml`, `.test.ts`) | reruns that file |
| a helper next to the tests (a brain module, a shared `.ts`) | reruns every test |
| the plugin jar | restarts the server with the new jar, then reruns every test |
| source files, with `--build-on-change` | runs `build:` from hopper.yml, and the new jar then triggers a restart |

Hopper waits until the jar stops growing before it swaps it, so a build that is still writing the file doesn't
cause a half-loaded plugin.

## Options

| Option | Meaning |
|---|---|
| `--all-cells` | keep every server of the matrix running, not only the first platform and version |
| `--build-on-change` | watch `src/` and run the `build:` command when a file changes |
| `--reload` | reload the plugin with `/reload confirm` instead of restarting the server |
| `--filter text` | only run tests whose name or file contains the text |
| `--version`, `--platform`, `--config`, `--docker`, `--local`, `--sandbox`, `--verbose` | as in `hopper test` |

## Restart or reload

By default Hopper restarts the server for a new jar. A restart is shorter than the first boot, because the server
folder, the patched server jar and the world are already in place (30.6 s against 50.0 s in the run above, on a
busy machine), and it gives you the same state a CI run starts from.

`--reload` is faster but runs `/reload`, which many plugins don't handle well: listeners register twice, static
state survives, scheduled tasks pile up. Use it for quick checks and run without it before you push.

## Things to know

- Watch mode doesn't write `hopper.lock`. It uses the lock as it is.
- Hopper doesn't reset plugin data between reruns, the same as between tests in a normal run. Set the state a test needs
  at its start.
- Hopper keeps the watch server folder in `.hopper/watch/`.
