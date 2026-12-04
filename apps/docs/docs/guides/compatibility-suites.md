---
title: Compatibility suites
---

# Compatibility suites

Most servers run your plugin next to others. `compat:` runs your tests again next to the plugins your users run, one set
at a time, and shows where yours stops working.

```yaml title="hopper.yml"
compat: popular
```

```text
  compatibility on paper-1.21.4
                                             alone        essentials   luckperms
  balance of an offline player               failed       failed       failed
  player buys a diamond sword                passed       passed       passed
  paying another player moves coins          passed       passed       passed
  ...
```

Each set becomes another column in the matrix: the cell `paper-1.21.4+essentials` is a Paper 1.21.4 server with your
plugin, your `plugins:`, and EssentialsX. The plain server runs too, so a test that fails only next to another
plugin stands out. The CLI prints the table and names the sets where tests that pass alone fail.

## Sets

```yaml
compat:
  - popular                                  # every preset below
  - essentials                               # one preset by name
  - towny: [modrinth:towny]                  # your own set
  - worldguard7: [modrinth:worldedit, "modrinth:worldguard@7.0.13"]
  - luckperms:
      plugins: [modrinth:luckperms]
      versions: [v5.4.141, v5.3.0]           # one set per version: luckperms-v5.4.141, luckperms-v5.3.0
```

| Preset | Plugins |
|---|---|
| `essentials` | EssentialsX (Modrinth) |
| `luckperms` | LuckPerms (Modrinth) |
| `vault` | Vault (Spigot) |
| `placeholderapi` | PlaceholderAPI (Hangar) |
| `worldguard` | WorldEdit and WorldGuard (Modrinth) |
| `protocollib` | ProtocolLib (Hangar) |

Plugins use the same specs as [dependencies](../config/dependencies.md) and land in `hopper.lock` like them.

## Cost

Every set boots another server per version. `compat: popular` on two versions is 14 servers, so run it on a schedule or
before releases, not on every push.
