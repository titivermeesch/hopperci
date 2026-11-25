package dev.hopperci.harness;

import com.google.gson.JsonObject;
import org.bukkit.Location;
import org.bukkit.entity.Entity;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;

/** Server-side view of floating text: custom names that are shown, and text display entities (1.19.4+). */
final class HudOps {
    private HudOps() {}

    static Object holograms(Threads threads, JsonObject args) throws Exception {
        final Location center = Convert.location(args.get("location"));
        final double r = args.has("radius") ? args.get("radius").getAsDouble() : 5;
        return threads.region(center, new Callable<Object>() {
            public Object call() {
                List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
                for (Entity e : center.getWorld().getNearbyEntities(center, r, r, r)) {
                    String text = displayText(e);
                    if (text == null && e.isCustomNameVisible()) text = Compat.customName(e);
                    if (text == null || text.trim().isEmpty()) continue;
                    Map<String, Object> m = new LinkedHashMap<String, Object>();
                    m.put("type", Compat.entityKey(e.getType()));
                    m.put("text", Convert.stripLegacy(text));
                    m.put("location", Convert.location(e.getLocation()));
                    out.add(m);
                }
                return out;
            }
        });
    }

    private static String displayText(Entity e) {
        try {
            Class<?> td = Class.forName("org.bukkit.entity.TextDisplay");
            if (!td.isInstance(e)) return null;
            try {
                Object component = td.getMethod("text").invoke(e);
                Class<?> serializer = Class.forName("net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer");
                Object plain = serializer.getMethod("plainText").invoke(null);
                Method serialize = serializer.getMethod("serialize", Class.forName("net.kyori.adventure.text.Component"));
                return (String) serialize.invoke(plain, component);
            } catch (Throwable notPaper) {
                return (String) td.getMethod("getText").invoke(e);
            }
        } catch (Throwable ignored) {
            return null;
        }
    }
}
