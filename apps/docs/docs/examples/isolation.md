---
sidebar_position: 8
title: Isolation and retries
---

# Isolation and retries

Three test files that show a fresh server per file and a retried test.

The project is in the `examples/isolation` folder of the Hopper repository.

## What it shows

- `isolation: file`: the block placed in one file is gone in the next
- `retries: 1`: a test that fails once passes on its retry, and Hopper marks it flaky

## Config

```yaml title="hopper.yml"
name: isolation
server:
  platform: paper
  version: "1.21.4"
isolation: file      # fresh server per test file
retries: 1           # rerun a failed test once
tests: hopper/tests
```

## A test

```yaml title="hopper/tests/b-fresh-world.yml"
name: the next file starts with a fresh world
players: [alice]
steps:
  - expect.block: { at: [9, 4, 9], is: air }
```

## Run it

```bash
cd examples/isolation
hopper test
```

## What to expect

All tests pass, and the CLI marks one test flaky.
