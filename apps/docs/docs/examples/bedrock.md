---
sidebar_position: 10
title: Bedrock players
---

# Bedrock players

A Paper server with Geyser and Floodgate, a Java bot and a Bedrock bot, and a small plugin that sends a Bedrock form.

The project is in the `examples/bedrock` folder of the Hopper repository.

## What it shows

- `bedrock: true` and `players: [alice, bedrock:bob]`
- Java and Bedrock players chatting with each other
- `bob.form` and `expect.form`

## Config

```yaml title="hopper.yml"
name: bedrock
server:
  platform: paper
  version: "1.21.4"
  memory: 1G
plugin: form-plugin/build/libs/FormDemo.jar
build: cd form-plugin && gradle jar -q
bedrock: true
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/bedrock.yml"
tests:
  - name: a Bedrock player runs a command and sees the reply
    players: [bedrock:bob]
    op: [bob]
    steps:
      - bob: /list
      - expect.chat: { player: bob, contains: "players online" }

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

  - name: Java players get a chat message instead of a form
    players: [alice]
    steps:
      - alice: /menu
      - expect.chat: { player: alice, contains: "Forms are for Bedrock players." }
```

## Run it

```bash
cd examples/bedrock
hopper test
```

## What to expect

All tests pass. Bedrock needs internet access, so it does not run with `--sandbox`.
