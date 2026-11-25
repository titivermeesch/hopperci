---
sidebar_position: 9
title: Isolation and retries
---

# Isolation and retries

## Isolation

By default every test file in a run shares one server per version. Hopper resets players between tests, but
your plugin's own data (files, databases, caches) and the world carry over.

Set `isolation: file` in hopper.yml to give each test file a fresh server folder:

```yaml title="hopper.yml"
isolation: file
```

Hopper restores the server folder from the prepared copy and boots again for each file. That costs one boot per
file (5 to 20 seconds), so use it when tests change the world or plugin data in ways you can't reset with
commands. Tests inside one file still share a server.

## Retries

Some tests depend on timing you can't control. Let Hopper rerun a failed test:

```yaml title="hopper.yml"
retries: 1
```

or for one test:

```yaml
name: the boss spawns after the countdown
retries: 2
steps: ...
```

A test that fails and then passes on a retry counts as passed, and Hopper marks it **flaky** in the CLI output, in
`result.json` (`attempts`, `flaky: true`) and the HTML report. The report keeps the steps of every attempt, prefixed with `attempt 1:`.

Treat a flaky test as a bug in the test or the plugin. Retries keep the build green while you find it.

## Screenshots and video

When a test fails, Hopper saves a picture of what its player saw. It can also record a video of each test. See
[Screenshots and video](./screenshots-and-video.md).
