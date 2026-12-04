---
sidebar_position: 6
title: Test-writing agent
---

# Test-writing agent

`hopper generate` starts an agent that writes tests for you. It runs your plugin on a live server, tries
commands and GUIs with bots, writes test files, runs them and fixes them until they pass or expose a plugin bug.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
hopper generate "cover /pay, /balance and the shop GUI, including invalid input"
```

```text
hopper agent  cover /pay, /balance and the shop GUI, including invalid input

  booting paper 1.21.4
  sandbox server ready
  › read_file src/main/java/dev/example/shop/Commands.java
  › try_steps - alice: /shop
  › write_test shop-buy.yml
  + shop-buy.yml
  › run_test shop-buy.yml
    ■ shop-buy.yml
  › write_test pay-validation.yml
  + pay-validation.yml
  › run_test pay-validation.yml
    ■ pay-validation.yml - expect.console "balance bob" containing "bob has 50 coins."

  suspected bugs
  - /pay accepts negative amounts: "/pay bob -50" takes 50 coins from bob and gives them to the sender.
```

## What it reads

- `plugin.yml`: commands, usage strings, permissions, dependencies.
- Config and message files bundled in your jar.
- The class list of your jar.
- Your source code under `src/`, when you run it from the repo.
- Your existing tests, so it does not duplicate them.

## What it does

The agent works with these tools:

| Tool | Does |
|---|---|
| `list_files`, `read_file` | reads your project's source and resources |
| `server_console` | runs a console command on the sandbox server |
| `try_steps` | runs ad-hoc steps with bots and returns everything they saw: chat, windows with slot contents, events, errors |
| `write_test` | validates and writes a YAML test file |
| `run_test` | runs a test file and returns the detailed result |
| `report_bug` | records a suspected bug in your plugin |

It reads exact message texts and slot numbers from the live server.

## Bugs versus wrong tests

When a test fails, the agent decides whether the test or the plugin is wrong. If the plugin contradicts its own
usage text, its config or common sense (negative payments, exceptions, items lost), the agent keeps the test
asserting the correct behaviour and reports the bug. You end up with a failing test that shows the bug, which you
fix in the plugin.

Read the generated tests before you commit them. The agent writes plain YAML you can edit.

## Options

```bash
hopper generate "<goal>" [--dir path] [--model claude-opus-5-5]
```

| Option | Meaning |
|---|---|
| `goal` | What to cover. Without one, the agent covers the main commands, permissions and GUIs. |
| `--dir` | Project folder. Defaults to the current folder. |
| `--model` | Claude model id. Default `claude-opus-5-5`, or `HOPPER_AGENT_MODEL`. |

The agent uses the first platform and version from hopper.yml for its sandbox server.

## Explaining a failure

`hopper triage` hands a failed test to the agent and asks why it failed:

```bash
hopper triage                      # newest run, first failed test
hopper triage .hopper/runs/<id> --test "paying a negative amount is rejected" --cell paper-1.21.4
```

The agent reads the failing steps and what the bots saw, searches the server log, looks at your plugin's
resources and source, and reruns the test on a sandbox server to check whether it fails every time. It answers
with a verdict and proposed fixes:

| Verdict | Meaning |
|---|---|
| `plugin_bug` | the plugin does the wrong thing, so the fix is a source change |
| `test_bug` | the test expects the wrong thing, so the fix is a test change |
| `flaky` | the test passes on some runs |
| `environment` | the server setup is wrong: missing dependency, config, version |
| `unknown` | not enough evidence |

The agent writes proposed fixes to `<runDir>/triage/` and leaves your project files untouched.

## Cost

The agent calls the Claude API with your key and you pay Anthropic for the tokens. A session that writes five to
ten tests makes about 30 to 60 model calls.
