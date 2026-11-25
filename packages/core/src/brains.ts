import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const require = createRequire(import.meta.url);
const { Vec3 } = require("vec3");
const pathfinderPkg = require("mineflayer-pathfinder");

/**
 * A brain drives one bot on its own: it decides where to walk, what to attack, what to use.
 * Return a function that stops it.
 */
export type Brain = (bot: any, options: Record<string, any>, api: BrainApi) => (() => void) | void | Promise<(() => void) | void>;

export interface BrainApi {
  log: (text: string) => void;
  Vec3: any;
  pathfinder: any;
}

export interface BrainSpec {
  use: string; // idle | wander | fighter | path to a module
  [option: string]: any;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

const idle: Brain = () => () => {};

const wander: Brain = (bot, o) => {
  const radius = Number(o.radius ?? 8);
  let stopped = false;
  ensurePathfinder(bot);
  const home = bot.entity?.position?.clone();
  const loop = async () => {
    while (!stopped) {
      try {
        if (home && Math.random() < 0.7) {
          const goal = new pathfinderPkg.goals.GoalNear(home.x + rand(-radius, radius), home.y, home.z + rand(-radius, radius), 1);
          bot.pathfinder.setGoal(goal);
        }
        await bot.look(rand(0, Math.PI * 2), rand(-0.4, 0.4), false);
        if (Math.random() < 0.2) {
          bot.setControlState("jump", true);
          setTimeout(() => bot.setControlState("jump", false), 300);
        }
      } catch {
        // between worlds
      }
      await sleep(rand(1500, 4000));
    }
  };
  loop();
  return () => {
    stopped = true;
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
  };
};

const WEAPONS = ["netherite_sword", "diamond_sword", "iron_sword", "stone_sword", "golden_sword", "gold_sword", "wooden_sword", "wood_sword", "netherite_axe", "diamond_axe", "iron_axe", "stone_axe"];

/**
 * Melee PvP: finds the nearest enemy, chases it, strafes, jumps for critical hits and backs off when low.
 * Options: skill (0..1), targets (players | mobs | all), ignore (names), range, teams (respect scoreboard teams).
 */
const fighter: Brain = (bot, o, api) => {
  const skill = Math.max(0, Math.min(1, Number(o.skill ?? 0.6)));
  const range = Number(o.range ?? 24);
  const targets = String(o.targets ?? "players");
  const ignore = new Set<string>((o.ignore ?? []).map((n: string) => n.toLowerCase()));
  const respectTeams = o.teams !== false;
  const oldCombat = bot.registry?.version?.["<"]?.("1.9") ?? false;
  const cooldownMs = oldCombat ? 120 + (1 - skill) * 200 : 600 + (1 - skill) * 300;
  ensurePathfinder(bot);

  let nextHit = 0;
  let strafeDir = 1;
  let nextStrafe = 0;
  let tick = 0;
  let equipped = false;

  const myTeam = () => bot.teamMap?.[bot.username];
  const isEnemy = (e: any) => {
    if (!e || e === bot.entity || !e.position || e.isValid === false) return false;
    if (e.type === "player") {
      if (targets === "mobs") return false;
      const name = String(e.username ?? "").toLowerCase();
      if (!name || ignore.has(name)) return false;
      const team = myTeam();
      if (respectTeams && team && bot.teamMap?.[e.username] === team) return false;
      const p = bot.players?.[e.username];
      if (p && (p.gamemode === 1 || p.gamemode === 3)) return false;
      return true;
    }
    if (targets === "players") return false;
    return e.type === "hostile" || e.kind === "Hostile mobs";
  };

  const equip = async () => {
    if (equipped) return;
    equipped = true;
    const items = bot.inventory.items();
    for (const name of WEAPONS) {
      const it = items.find((i: any) => i.name === name);
      if (it) {
        await bot.equip(it, "hand").catch(() => {});
        return;
      }
    }
  };

  const onTick = async () => {
    tick++;
    if (!bot.entity || bot.game?.gameMode === "spectator" || bot.game?.gameMode === "creative") return;
    if (tick % Math.max(1, Math.round(4 - skill * 3)) !== 0) return;
    const me = bot.entity.position;
    const enemies = Object.values(bot.entities as Record<string, any>)
      .filter(isEnemy)
      .map((e) => ({ e, d: e.position.distanceTo(me) }))
      .filter((x) => x.d <= range)
      .sort((a, b) => a.d - b.d);
    const target = enemies[0]?.e;
    if (!target) {
      bot.setControlState("sprint", false);
      bot.setControlState("left", false);
      bot.setControlState("right", false);
      return;
    }
    await equip();
    const dist = enemies[0].d;
    const lowHealth = (bot.health ?? 20) <= 6 && skill > 0.3;
    const aimError = (1 - skill) * 0.6;
    const aim = target.position.offset(rand(-aimError, aimError), (target.height ?? 1.8) * 0.85, rand(-aimError, aimError));
    bot.lookAt(aim, true).catch(() => {});

    if (lowHealth && dist < 6) {
      bot.pathfinder.setGoal(null);
      bot.setControlState("back", true);
      bot.setControlState("sprint", true);
      setTimeout(() => bot.setControlState("back", false), 400);
      return;
    }
    if (dist > 3) {
      bot.pathfinder.setGoal(new pathfinderPkg.goals.GoalFollow(target, 2), true);
      bot.setControlState("sprint", true);
    } else {
      bot.pathfinder.setGoal(null);
      bot.setControlState("forward", dist > 2.2);
      const now = Date.now();
      if (now > nextStrafe) {
        strafeDir = Math.random() < 0.5 ? -1 : 1;
        nextStrafe = now + rand(400, 1200);
      }
      bot.setControlState("left", skill > 0.4 && strafeDir < 0);
      bot.setControlState("right", skill > 0.4 && strafeDir > 0);
    }
    const now = Date.now();
    if (dist <= 3.4 && now >= nextHit) {
      if (!oldCombat && skill > 0.5 && bot.entity.onGround && Math.random() < skill * 0.5) {
        bot.setControlState("jump", true);
        setTimeout(() => bot.setControlState("jump", false), 100);
        await sleep(280);
      }
      bot.attack(target);
      nextHit = now + cooldownMs * rand(0.9, 1.2);
    }
  };
  const handler = () => {
    onTick().catch(() => {});
  };
  bot.on("physicsTick", handler);
  bot.on("respawn", () => (equipped = false));
  api.log(`fighter brain on (skill ${skill})`);
  return () => {
    bot.removeListener("physicsTick", handler);
    bot.pathfinder?.setGoal(null);
    bot.clearControlStates();
  };
};

export const BUILTIN_BRAINS: Record<string, Brain> = { idle, wander, fighter };

function ensurePathfinder(bot: any) {
  if (bot.pathfinder) return;
  bot.loadPlugin(pathfinderPkg.pathfinder);
  const m = new pathfinderPkg.Movements(bot);
  m.canDig = false;
  bot.pathfinder.setMovements(m);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

const here = dirname(fileURLToPath(import.meta.url));
const ALIASES: Record<string, string> = {
  vec3: require.resolve("vec3"),
  "mineflayer-pathfinder": require.resolve("mineflayer-pathfinder"),
  mineflayer: require.resolve("mineflayer"),
  "minecraft-data": require.resolve("minecraft-data"),
  "@hopperci/core/brains": join(here, "brains.js"),
};

const loaded = new Map<string, Brain>();

/** Resolve a brain name or module path (relative to `baseDir`, which must contain it). */
export async function loadBrain(use: string, baseDir: string): Promise<Brain> {
  if (BUILTIN_BRAINS[use]) return BUILTIN_BRAINS[use];
  const full = resolve(baseDir, use);
  const rel = relative(baseDir, full);
  if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`brain module ${use} must be inside the tests folder`);
  const cached = loaded.get(full);
  if (cached) return cached;
  const jiti = createJiti(import.meta.url, { alias: ALIASES, moduleCache: false, fsCache: false });
  const mod: any = await jiti.import(full);
  const fn = mod.default ?? mod.brain;
  if (typeof fn !== "function") throw new Error(`${use} must export a default function (bot, options, api) => stop`);
  loaded.set(full, fn);
  return fn;
}

export function parseBrainSpec(v: unknown): BrainSpec | null {
  if (v === null || v === undefined || v === false || v === "off") return null;
  if (typeof v === "string") return { use: v };
  if (typeof v === "object" && (v as any).use) return v as BrainSpec;
  throw new Error(`brain must be a name, a module path, "off", or { use: ..., options }`);
}

export async function startBrain(bot: any, spec: BrainSpec, baseDir: string, log: (t: string) => void): Promise<() => void> {
  const brain = await loadBrain(spec.use, baseDir);
  const { use: _u, ...options } = spec;
  const stop = await brain(bot, options, { log, Vec3, pathfinder: pathfinderPkg });
  return typeof stop === "function" ? stop : () => {};
}
