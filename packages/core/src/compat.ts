import { compareVersions } from "./util.js";

// Per-version quirks for old servers on new JDKs. Add rows here as they are found; keep the reason next to each.

export function versionProperties(version: string): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  // Old Netty native transport (epoll) breaks player connections on Java 17+ (seen on Spigot 1.8.8).
  if (compareVersions(version, "1.17") < 0) out["use-native-transport"] = false;
  return out;
}

export function versionJvmFlags(version: string): string[] {
  // Paper refuses to start on a newer JDK than it knows (1.16.5 on Java 17) without this.
  return ["-DPaper.IgnoreJavaVersion=true"];
}

export function explainBootFailure(log: string, version: string): string | null {
  const m = log.match(/Unsupported class file major version (\d+)/);
  if (m) {
    const java = Number(m[1]) - 44;
    const old = compareVersions(version, "1.13") >= 0 && compareVersions(version, "1.16") < 0;
    return (
      `The plugin's class files target Java ${java} (class file version ${m[1]}), which this server cannot read` +
      (old ? `: CraftBukkit 1.13-1.15 rewrites plugin bytecode with an old ASM library. Compile with --release 8 (or 11) for these versions.` : `. Compile for an older Java release.`)
    );
  }
  const folia = log.match(/Could not load plugin '(.+?)' as it is not marked as supporting Folia/);
  if (folia) return `${folia[1]} is not marked as Folia-compatible. Add "folia-supported: true" to its plugin.yml once it uses Folia's schedulers, or drop folia from server.platform.`;
  if (/UnsupportedClassVersionError/.test(log)) return "A plugin was compiled for a newer Java than the server runs on. Lower the plugin's Java target or test newer versions only.";
  if (/Could not load 'plugins[\\/].*' in folder 'plugins'/.test(log) && /InvalidDescriptionException/.test(log)) return "A plugin.yml is invalid; see the server log.";
  if (/Unknown\/missing dependency plugins: \[(.*?)\]/.test(log)) return `Missing dependency plugins: ${log.match(/Unknown\/missing dependency plugins: \[(.*?)\]/)![1]}. Add them under plugins: in hopper.yml.`;
  return null;
}

/** Modern id -> name a 1.8-1.12 server reports. Only common blocks and items; extend as needed. */
const LEGACY_NAMES: Record<string, string> = {
  grass_block: "grass",
  short_grass: "long_grass",
  oak_planks: "wood",
  oak_log: "log",
  oak_leaves: "leaves",
  white_wool: "wool",
  terracotta: "hard_clay",
  white_terracotta: "stained_clay",
  cobblestone_wall: "cobble_wall",
  oak_sapling: "sapling",
  sugar_cane: "sugar_cane_block",
  nether_quartz_ore: "quartz_ore",
  oak_door: "wooden_door",
  oak_fence: "fence",
  oak_slab: "wood_step",
  stone_slab: "step",
  bricks: "brick",
  spawner: "mob_spawner",
  crafting_table: "workbench",
  furnace: "furnace",
  red_bed: "bed_block",
  golden_apple: "golden_apple",
  gold_ingot: "gold_ingot",
  cooked_beef: "cooked_beef",
  player_head: "skull_item",
  oak_sign: "sign",
  map: "empty_map",
  filled_map: "map",
  gunpowder: "sulphur",
  snowball: "snow_ball",
  experience_bottle: "exp_bottle",
  firework_rocket: "firework",
  golden_sword: "gold_sword",
  golden_pickaxe: "gold_pickaxe",
  golden_axe: "gold_axe",
  golden_shovel: "gold_spade",
  wooden_shovel: "wood_spade",
  stone_shovel: "stone_spade",
  iron_shovel: "iron_spade",
  diamond_shovel: "diamond_spade",
  wooden_sword: "wood_sword",
  wooden_pickaxe: "wood_pickaxe",
  wooden_axe: "wood_axe",
  golden_helmet: "gold_helmet",
  golden_chestplate: "gold_chestplate",
  golden_leggings: "gold_leggings",
  golden_boots: "gold_boots",
};

/** True when the type a server reported names the expected item, accounting for pre-1.13 names. */
export function sameType(reported: string, expected: string): boolean {
  if (reported === expected) return true;
  return LEGACY_NAMES[expected] === reported || LEGACY_NAMES[reported] === expected;
}

export function flatSurfaceY(_version: string): number {
  return 4;
}
