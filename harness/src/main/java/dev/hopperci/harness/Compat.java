package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.command.CommandSender;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.scoreboard.Objective;
import org.bukkit.scoreboard.Score;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;

import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.function.Consumer;

final class Compat {
    private Compat() {}

    static final boolean CURRENT_TICK = hasMethod(Bukkit.class, "getCurrentTick");
    static final boolean MC_VERSION = hasMethod(Bukkit.class, "getMinecraftVersion");
    static final boolean CREATE_SENDER = hasMethod(Bukkit.class, "createCommandSender", Consumer.class);
    static final boolean TICK_MANAGER = hasMethod(Bukkit.class, "getServerTickManager");
    static final boolean ADVENTURE = hasClass("net.kyori.adventure.text.Component") && hasMethod(ItemMeta.class, "displayName");
    static final boolean ENTITY_ADVENTURE = ADVENTURE && hasMethod(Entity.class, "customName");
    static final boolean TEAM_ADVENTURE = ADVENTURE && hasMethod(Team.class, "prefix");
    static final boolean OBJECTIVE_ADVENTURE = ADVENTURE && hasMethod(Objective.class, "displayName");
    static final boolean KEYS = hasMethod(Material.class, "getKey");
    static final boolean ENCHANT_KEYS = hasMethod(Enchantment.class, "getKey");
    static final boolean EFFECT_KEYS = hasMethod(PotionEffectType.class, "getKey");
    static final boolean ENTITY_KEYS = hasMethod(EntityType.class, "getKey");
    static final boolean IS_AIR = hasMethod(Material.class, "isAir");
    static final boolean BLOCK_DATA = hasMethod(Block.class, "getBlockData");
    static final boolean STORAGE_CONTENTS = hasMethod(PlayerInventory.class, "getStorageContents");
    static final boolean TELEPORT_ASYNC = hasMethod(Entity.class, "teleportAsync", Location.class);
    static final boolean SCOREBOARD_TAGS = hasMethod(Entity.class, "getScoreboardTags");
    static final boolean ENTRY_TEAM = hasMethod(Scoreboard.class, "getEntryTeam", String.class);
    static final boolean SCORE_SET = hasMethod(Score.class, "isScoreSet");
    static final boolean SET_TYPE_PHYSICS = hasMethod(Block.class, "setType", Material.class, boolean.class);

    static boolean hasClass(String name) {
        try {
            Class.forName(name, false, Compat.class.getClassLoader());
            return true;
        } catch (ClassNotFoundException | LinkageError e) {
            return false;
        }
    }

    static boolean hasMethod(Class<?> cls, String name, Class<?>... params) {
        try {
            cls.getMethod(name, params);
            return true;
        } catch (NoSuchMethodException | LinkageError e) {
            return false;
        }
    }

    static String minecraftVersion() {
        if (MC_VERSION) return Bukkit.getMinecraftVersion();
        String v = Bukkit.getBukkitVersion();
        int dash = v.indexOf('-');
        return dash > 0 ? v.substring(0, dash) : v;
    }

    @SuppressWarnings("deprecation")
    static String materialKey(Material m) {
        return KEYS ? m.getKey().getKey() : m.name().toLowerCase(Locale.ROOT);
    }

    static boolean isAir(Material m) {
        if (IS_AIR) return m.isAir();
        String n = m.name();
        return n.equals("AIR") || n.endsWith("_AIR");
    }

    @SuppressWarnings("deprecation")
    static String enchantKey(Enchantment e) {
        return ENCHANT_KEYS ? e.getKey().getKey() : e.getName().toLowerCase(Locale.ROOT);
    }

    @SuppressWarnings("deprecation")
    static String effectKey(PotionEffectType t) {
        return EFFECT_KEYS ? t.getKey().getKey() : t.getName().toLowerCase(Locale.ROOT);
    }

    static String entityKey(EntityType t) {
        if (ENTITY_KEYS) {
            try {
                if (t.getKey() != null) return t.getKey().getKey();
            } catch (IllegalArgumentException ignored) {
            }
        }
        return t.name().toLowerCase(Locale.ROOT);
    }

    @SuppressWarnings("deprecation")
    static String blockData(Block b) {
        return BLOCK_DATA ? Modern.blockData(b) : String.valueOf(b.getData());
    }

    @SuppressWarnings("deprecation")
    static void setType(Block b, Material m) {
        if (SET_TYPE_PHYSICS) b.setType(m, false);
        else b.setType(m);
    }

    static ItemStack[] storageContents(PlayerInventory inv) {
        return STORAGE_CONTENTS ? inv.getStorageContents() : inv.getContents();
    }

    @SuppressWarnings("deprecation")
    static String displayName(ItemMeta meta) {
        if (ADVENTURE) return Convert.stripLegacy(Adventure.displayName(meta));
        return meta.hasDisplayName() ? Convert.stripLegacy(meta.getDisplayName()) : null;
    }

    @SuppressWarnings("deprecation")
    static List<String> lore(ItemMeta meta) {
        if (ADVENTURE) {
            List<String> out = new ArrayList<>();
            for (String s : Adventure.lore(meta)) out.add(Convert.stripLegacy(s));
            return out;
        }
        List<String> out = new ArrayList<>();
        if (meta.hasLore()) for (String s : meta.getLore()) out.add(Convert.stripLegacy(s));
        return out;
    }

    @SuppressWarnings("deprecation")
    static void setDisplayName(ItemMeta meta, String name) {
        if (ADVENTURE) Adventure.setDisplayName(meta, name);
        else meta.setDisplayName(name);
    }

    @SuppressWarnings("deprecation")
    static String customName(Entity e) {
        return Convert.stripLegacy(ENTITY_ADVENTURE ? Adventure.customName(e) : e.getCustomName());
    }

    @SuppressWarnings("deprecation")
    static String teamText(Team team, String entry) {
        return TEAM_ADVENTURE ? Adventure.teamText(team, entry) : team.getPrefix() + entry + team.getSuffix();
    }

    @SuppressWarnings("deprecation")
    static String objectiveTitle(Objective o) {
        return Convert.stripLegacy(OBJECTIVE_ADVENTURE ? Adventure.objectiveTitle(o) : o.getDisplayName());
    }

    @SuppressWarnings("deprecation")
    static Team entryTeam(Scoreboard board, String entry) {
        if (ENTRY_TEAM) return board.getEntryTeam(entry);
        for (Team t : board.getTeams()) if (t.getEntries().contains(entry)) return t;
        return null;
    }

    static boolean scoreSet(Score score) {
        return SCORE_SET ? score.isScoreSet() : score.getScore() != 0;
    }

    static List<String> scoreboardTags(Entity e) {
        return SCOREBOARD_TAGS ? new ArrayList<>(e.getScoreboardTags()) : Collections.<String>emptyList();
    }

    static boolean isComponent(Object o) {
        return ADVENTURE && Adventure.isComponent(o);
    }

    static String componentText(Object o) {
        return Convert.stripLegacy(Adventure.plain(o));
    }

    static CommandSender captureSender(List<String> output) {
        if (CREATE_SENDER) {
            try {
                return Adventure.captureSender(output);
            } catch (UnsupportedOperationException ignored) {
            }
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    static double maxHealth(Player p) {
        for (String name : new String[]{"MAX_HEALTH", "GENERIC_MAX_HEALTH"}) {
            try {
                Class<?> attribute = Class.forName("org.bukkit.attribute.Attribute");
                Field f = attribute.getField(name);
                Object attr = f.get(null);
                Method get = Player.class.getMethod("getAttribute", attribute);
                Object instance = get.invoke(p, attr);
                if (instance == null) continue;
                return (Double) Class.forName("org.bukkit.attribute.AttributeInstance").getMethod("getValue").invoke(instance);
            } catch (ReflectiveOperationException | LinkageError | RuntimeException ignored) {
            }
        }
        try {
            return p.getMaxHealth();
        } catch (Throwable t) {
            return 20.0;
        }
    }
}
