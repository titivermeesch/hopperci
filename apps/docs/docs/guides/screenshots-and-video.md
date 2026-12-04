---
sidebar_position: 10
title: Screenshots and video
---

# Screenshots and video

When a test fails, Hopper shows you what the player saw. With a camera account set up, that picture comes from
the real Minecraft client: real textures, lighting, entities, and chat on screen. Hopper can also record a video of
every test.

## Camera or built-in renderer

| | In-game camera | Built-in renderer |
|---|---|---|
| Needs | `hopper camera login` with an account that owns Minecraft: Java Edition, Linux with Xvfb, Mesa and ffmpeg | nothing, on by default |
| Blocks and textures | the real game, with lighting | default textures, no lighting |
| Players and mobs | yes | yes, with default textures |
| Chat, action bar, titles, boss bars | on screen | no |
| Open menus (chest GUIs, anvils) | on screen | no |
| Holograms, nametags, particles | on screen | no |
| Heights | any | y 0 to 255 only |
| Video | yes | no |
| Cost | starts a game client per run, about 1 GB of memory and one core | a headless browser, about 2 s per picture |

Pictures only help you read a failure. Your tests check chat, menus, items, holograms, boss bars and the rest
through the bot's view of the game state, so they pass or fail the same way with either. See
[Assertions](./assertions.md) and [The HUD, holograms and effects](./hud.md).

## How it works

Hopper starts the Minecraft Java client on a virtual display (Xvfb, software OpenGL) and joins it to the test
server as an invisible spectator: the camera. Other players can't see it, it sends no join message, and Hopper
leaves it out of player counts, `reset` and load test numbers.

For each test the camera watches the first player in first person. A spectator doesn't get the menus or chat of
the player it watches, so Hopper mirrors them: when the player opens a menu, the camera opens the same one and sees
it change as the bot clicks, and every chat line the bot gets also appears in the camera's chat. When a step fails,
the camera switches to that step's player and Hopper saves a 1280x720 PNG of the screen. In a proxy network the camera follows the player to the
backend they are on.

## Turn it on

```bash
hopper camera login
```

Open the link it prints, enter the code, and sign in with the Microsoft account that owns Minecraft: Java Edition.
Hopper keeps the tokens in `~/.config/hopper/camera/` and refreshes them. `hopper camera status` shows the account,
`hopper camera logout` removes it.

The next `hopper test` downloads the client for each server version once into `~/.cache/hopper/camera/`: about
200 MB for the first version (Hopper skips sound files), less for each further version because versions share
libraries and assets.

You also need `Xvfb` and `ffmpeg` on the machine, and the Java version the client needs (21 for 1.20.5 and newer).
Without them, or without a login, Hopper uses the built-in renderer and says so once.

## Why a Minecraft account

Mojang's EULA lets you run the game when you own it. The camera is the real game, so it signs in with an account
that owns it, the same way the launcher does. Hopper checks the account's entitlement at login and never starts
the client without one. Your test bots don't need accounts because they are protocol clients.

Use a separate account for the camera if you run Hopper on shared machines.

## Settings

```yaml title="hopper.yml"
screenshots: failures   # failures (default) | steps | off
video: off              # off (default) | failures | all
```

| Setting | Effect |
|---|---|
| `screenshots: failures` | one picture at the failing step |
| `screenshots: steps` | a picture after every action step |
| `video: failures` | records every test, keeps the video of tests that failed |
| `video: all` | keeps every video |

To change it for one run, pass `--screenshots steps|failures|off` or `--video all|failures|off` to `hopper test`.

Videos are H.264 at 15 frames per second, about 1 to 2 MB per minute of test.

To record a video worth showing, for a store page or a demo, raise the quality and slow the run down:

```bash
HOPPER_CAMERA_SIZE=1920x1080 HOPPER_CAMERA_FPS=30 HOPPER_CAMERA_CRF=18 HOPPER_STEP_PAUSE_MS=1200 hopper test --video all
```

Menus scale with the screen size, and the pause after every step lets a viewer follow what the bot does. Step
times in the results stay the real ones because the pause isn't counted.

## The built-in renderer

Without a camera, Hopper draws the world from the bot's position with a WebGL renderer in a headless browser. It
shows blocks and entities with default textures, without lighting, chat or GUIs, and only between y = 0 and 255.
In `result.json`, pictures from the renderer carry `"source": "renderer"` and camera pictures `"source": "client"`.

## Cost

| | Time | Disk |
|---|---|---|
| First run per version | 10 to 30 s download | up to 200 MB in the cache |
| Each server boot | 15 to 20 s more, while the client starts and joins | |
| Each screenshot | about 1 s | 0.5 to 1 MB |

The client uses one CPU core and about 1 GB of memory while a cell runs.

## Troubleshooting

- **"screenshots use the built-in renderer"**: the line names the reason (no login, Xvfb or ffmpeg missing, the
  client version is not in the cache).
- **"camera client did not join"**: the client log is in `.hopper/runs/<id>/cells/<key>/camera/client.log`. A
  plugin that kicks unknown players, a whitelist, or a full server stops the camera too.
- **Black or empty pictures**: software OpenGL needs the Mesa drivers (`libgl1-mesa-dri` on Debian and Ubuntu).
- **Old versions**: clients before 1.20.5 need Java 8 or 17 locally. Hopper picks the exact version the client
  asks for and falls back to the renderer when it is missing.
