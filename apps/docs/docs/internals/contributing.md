---
sidebar_position: 4
title: Contributing
---

# Contributing

## Setup

```bash
git clone <repo> && cd hopper
pnpm install
pnpm harness     # needs Java 21 and Gradle; copies the jar into packages/core/assets
pnpm build
```

## Run the examples

```bash
cd examples/shop-plugin
gradle shadowJar
node ../../packages/cli/dist/index.js test --no-build
```

`examples/shop-plugin` has two planted bugs, and its tests should report 6 passed and 2 failed on every version.
`examples/vanilla-matrix` checks basics from 1.8.8 to 1.21.4 without a plugin of its own.

## Unit tests

```bash
pnpm --filter @hopperci/core test
```

## Docs

```bash
cd apps/docs
pnpm dev                         # http://localhost:3030
```

## Adding a step

1. Add the method to `TestContext`, `ServerApi` or `Expectations` in `packages/core/src/context.ts`, or a bot
   action in `bot.ts`.
2. Map the YAML key in `packages/core/src/tests.ts` (`runStep` and the lists at the top).
3. Document it in `packages/agent/src/reference.ts` so the agent can use it, and in
   `apps/docs/docs/reference/steps.md`.
4. If it needs new server access, add an op to the harness and to `docs/SPEC.md`.

## Crash reports and usage counts

`packages/cli/src/telemetry.ts` sends CLI crashes and usage to Sentry without the Sentry SDK. Crashes arrive as
issues. Each command arrives as a transaction named `hopper <command>`, with the features as tags and the counts
as measurements. Query them in Sentry's Explore or Discover, grouped by tag. Set the project's DSN in
`BUILT_IN_DSN` before a release. Without it, both are off. `HOPPER_SENTRY_DSN` overrides it, which is how you point
a local build at a test project. Check a setup with `hopper telemetry test`.
