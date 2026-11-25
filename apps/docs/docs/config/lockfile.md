---
sidebar_position: 4
title: hopper.lock
---

# hopper.lock

The first `hopper test` writes `hopper.lock` next to hopper.yml. It records the exact server build and the
sha256 of every dependency jar Hopper downloaded:

```json title="hopper.lock"
{
  "servers": {
    "paper 1.21.4": { "version": "1.21.4", "build": "1.21.4-232", "sha256": "5ee4f542..." },
    "paper latest": { "version": "26.3", "build": "26.3-41", "sha256": "0c1d..." }
  },
  "plugins": {
    "modrinth:luckperms on 1.21.4": { "pinned": "modrinth:luckperms@v5.4.141", "sha256": "9a7e..." }
  }
}
```

Commit it. Later runs download the same builds and refuse a jar whose hash changed:

```text
modrinth:luckperms: downloaded jar does not match the sha256 in hopper.lock (run with --update-lock if the change is expected)
```

To move to newer builds:

```bash
hopper test --update-lock
```

