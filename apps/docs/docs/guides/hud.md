---
sidebar_position: 8
title: The HUD, holograms and effects
---

# The HUD, holograms and effects

These checks read what a player's client received, the same way a real player sees it.

## Boss bars

```yaml
- expect.bossbar: { player: alice, contains: "Raid incoming", progress: { min: 0.4, max: 0.6 }, color: red }
```

Text match (`contains`, `equals`, `matches`, or `title:`), `progress` from 0 to 1, and `color` (`pink`, `blue`,
`red`, `green`, `yellow`, `purple`, `white`). Boss bars exist from 1.9 on.

## Tab list

```yaml
- expect.tablist: { player: alice, header: "Welcome", footer: "Players online", has: bob, lacks: carol }
```

`header` and `footer` take a string (contains) or a text match. `has` and `lacks` check the player list.

## Nametags

```yaml
- expect.nametag: { player: bob, of: alice, prefix: "[VIP]", suffix: "*", contains: "[VIP] alice" }
```

Checks what `bob` sees above `alice`'s head and in the tab list: the scoreboard team prefix and suffix around the name.
`contains`, `equals` and `matches` check the whole tag.

## Holograms

```yaml
- expect.hologram: { near: { at: [3, 5, 3], radius: 3 }, contains: "Daily rewards" }
```

Floating text near a point: armor stands and other entities with a visible name, and text displays (1.19.4+).
Hopper reads the entities each bot's client knows about, so holograms that exist only as packets (the way
DecentHolograms and similar plugins draw them) count too. When no bot sees a match, Hopper also asks the server.
Add `player: alice` to check one player's view.

## Particles

```yaml
- alice: /fireworks
- expect.particle: { player: alice, type: flame, count: 10, near: { at: [0, 5, 0], radius: 4 } }
```

Particles `alice`'s client received since the last action. `type` is the particle id (`flame`, `heart`,
`happy_villager`). `count` is the minimum number of particles; `near` limits where they appeared.

## Sounds

```yaml
- expect.sound: { player: alice, name: experience_orb }
```

Sounds `alice` heard since the last action. `name` matches part of the sound id, so `experience_orb` matches
`entity.experience_orb.pickup`. `near` works as for particles.

All of these wait and retry like every other expectation, and take `not: true` to check that something does
not happen.
