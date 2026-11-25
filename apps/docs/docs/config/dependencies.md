---
sidebar_position: 2
title: Dependencies
---

# Dependencies

List the plugins your plugin needs under `plugins:`. Hopper downloads them for each server version and installs
them next to your plugin.

```yaml
plugins:
  - modrinth:luckperms              # newest release for the server version
  - modrinth:luckperms@v5.4.141     # exact version
  - hangar:EssentialsX/Essentials
  - hangar:ViaVersion@5.2.1
  - spigot:34315                    # Vault, by Spigot resource id
  - url:https://ci.example.com/MyLib.jar
  - ./libs/PremiumDep.jar           # local file in your repo
```

| Source | Format | Notes |
|---|---|---|
| Modrinth | `modrinth:<slug>[@<version>]` | Picks a Paper, Spigot, Bukkit, Folia or Purpur build for the server version, falling back to the newest. |
| Hangar | `hangar:[<owner>/]<slug>[@<version>]` | Paper builds from hangar.papermc.io. |
| Spigot | `spigot:<id>[@<versionId>]` | Through the Spiget API. Free resources only; premium and externally hosted resources need a local path or `url:`. |
| URL | `url:<https url>` | Any direct jar link. |
| Local | `./path/to/plugin.jar` | Inside the project folder. Commit it or produce it in `build:`. |

Hopper pins every download in [hopper.lock](./lockfile.md).

## Strict loading

A run stops with an error when any plugin, yours or a dependency, fails to enable. Hopper prints the reason from
the server log when it recognises it: missing dependencies, a plugin compiled for a newer Java, or a plugin not
marked for Folia. See [Troubleshooting](../troubleshooting.md).

## ViaVersion

When a server runs a newer protocol than the bots speak, Hopper adds ViaVersion and ViaBackwards on its own. You
don't need to list them.
