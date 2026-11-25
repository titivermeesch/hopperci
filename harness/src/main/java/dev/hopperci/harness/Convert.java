package dev.hopperci.harness;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.OfflinePlayer;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.enchantments.Enchantment;
import org.bukkit.entity.Entity;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

final class Convert {
    private Convert() {}

    static String stripLegacy(String text) {
        if (text == null) return null;
        return ChatColor.stripColor(text);
    }

    static Map<String, Object> item(ItemStack stack, int slot) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("slot", slot);
        out.put("type", key(stack.getType()));
        out.put("amount", stack.getAmount());
        String name = null;
        List<String> lore = new ArrayList<>();
        Map<String, Object> enchants = new LinkedHashMap<>();
        if (stack.hasItemMeta()) {
            ItemMeta meta = stack.getItemMeta();
            name = Compat.displayName(meta);
            lore = Compat.lore(meta);
        }
        for (Map.Entry<Enchantment, Integer> e : stack.getEnchantments().entrySet()) {
            enchants.put(Compat.enchantKey(e.getKey()), e.getValue());
        }
        out.put("name", name);
        out.put("lore", lore);
        out.put("enchants", enchants);
        return out;
    }

    static List<Map<String, Object>> items(ItemStack[] contents) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (int i = 0; i < contents.length; i++) {
            ItemStack stack = contents[i];
            if (stack == null || Compat.isAir(stack.getType()) || stack.getAmount() <= 0) continue;
            out.add(item(stack, i));
        }
        return out;
    }

    static String key(Material material) {
        return Compat.materialKey(material);
    }

    static Material material(String type) {
        if (type == null) throw new IllegalArgumentException("missing item/block type");
        String t = type.trim();
        if (!Compat.KEYS && t.toLowerCase(Locale.ROOT).startsWith("minecraft:")) t = t.substring(10);
        Material material = Material.matchMaterial(t);
        if (material == null) throw new IllegalArgumentException("unknown material: " + type);
        return material;
    }

    static Map<String, Object> location(Location loc) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("world", loc.getWorld() == null ? null : loc.getWorld().getName());
        out.put("x", loc.getX());
        out.put("y", loc.getY());
        out.put("z", loc.getZ());
        out.put("yaw", loc.getYaw());
        out.put("pitch", loc.getPitch());
        return out;
    }

    static Location location(JsonElement json) {
        if (json == null || json.isJsonNull()) throw new IllegalArgumentException("missing location");
        if (json.isJsonArray()) {
            JsonArray a = json.getAsJsonArray();
            if (a.size() < 3) throw new IllegalArgumentException("location array needs [x, y, z]");
            return new Location(defaultWorld(), a.get(0).getAsDouble(), a.get(1).getAsDouble(), a.get(2).getAsDouble());
        }
        JsonObject o = json.getAsJsonObject();
        World world = o.has("world") && !o.get("world").isJsonNull() ? world(o.get("world").getAsString()) : defaultWorld();
        Location loc = new Location(world, num(o, "x"), num(o, "y"), num(o, "z"));
        if (o.has("yaw")) loc.setYaw(o.get("yaw").getAsFloat());
        if (o.has("pitch")) loc.setPitch(o.get("pitch").getAsFloat());
        return loc;
    }

    static World defaultWorld() {
        return Bukkit.getWorlds().get(0);
    }

    static World world(String name) {
        World world = Bukkit.getWorld(name);
        if (world == null) throw new IllegalArgumentException("unknown world: " + name);
        return world;
    }

    private static double num(JsonObject o, String key) {
        if (!o.has(key)) throw new IllegalArgumentException("location is missing " + key);
        return o.get(key).getAsDouble();
    }

    static String formatNumber(double d) {
        if (d == Math.rint(d) && !Double.isInfinite(d)) return Long.toString((long) d);
        return String.format(Locale.ROOT, "%.2f", d);
    }

    static Object value(Object v) {
        if (v == null) return null;
        if (v instanceof String) return stripLegacy((String) v);
        if (v instanceof Boolean) return v;
        if (v instanceof Number) {
            double d = ((Number) v).doubleValue();
            if (Double.isNaN(d) || Double.isInfinite(d)) return String.valueOf(d);
            return v;
        }
        if (v instanceof Character) return v.toString();
        if (v instanceof Entity) return ((Entity) v).getName();
        if (v instanceof OfflinePlayer) return ((OfflinePlayer) v).getName();
        if (v instanceof CommandSender) return ((CommandSender) v).getName();
        if (v instanceof World) return ((World) v).getName();
        if (v instanceof Location) {
            Location l = (Location) v;
            String world = l.getWorld() == null ? "null" : l.getWorld().getName();
            return world + " " + formatNumber(l.getX()) + " " + formatNumber(l.getY()) + " " + formatNumber(l.getZ());
        }
        if (v instanceof ItemStack) return key(((ItemStack) v).getType());
        if (v instanceof Enum<?>) return ((Enum<?>) v).name().toLowerCase(Locale.ROOT);
        if (Compat.isComponent(v)) return Compat.componentText(v);
        String s = String.valueOf(v);
        return s.length() > 200 ? s.substring(0, 200) : s;
    }

    /** Calls a public no-arg method by name, for API types whose shape changed between versions. */
    static Object call(Object target, String method) {
        try {
            Method m = findPublic(target.getClass(), method);
            return m.invoke(target);
        } catch (ReflectiveOperationException | RuntimeException e) {
            throw new IllegalStateException("could not call " + method + " on " + target.getClass().getName() + ": " + e);
        }
    }

    private static Method findPublic(Class<?> cls, String name) throws NoSuchMethodException {
        for (Class<?> c = cls; c != null; c = c.getSuperclass()) {
            for (Class<?> i : c.getInterfaces()) {
                try {
                    return i.getMethod(name);
                } catch (NoSuchMethodException ignored) {
                }
            }
        }
        Method m = cls.getMethod(name);
        m.setAccessible(true);
        return m;
    }
}
