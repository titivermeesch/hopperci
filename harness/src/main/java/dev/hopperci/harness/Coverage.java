package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.command.PluginCommand;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.server.ServerCommandEvent;
import org.bukkit.plugin.EventExecutor;
import org.bukkit.plugin.Plugin;

import java.io.File;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

/** Counts commands run and plugin events fired, so tests can report what they exercised. */
final class Coverage implements Listener {
    private final Plugin harness;
    private final Map<String, AtomicInteger> commands = new ConcurrentHashMap<String, AtomicInteger>();
    private final Map<String, AtomicInteger> events = new ConcurrentHashMap<String, AtomicInteger>();
    private volatile boolean eventsRegistered = false;

    Coverage(Plugin harness) {
        this.harness = harness;
        Bukkit.getPluginManager().registerEvents(this, harness);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = false)
    public void onPlayerCommand(PlayerCommandPreprocessEvent e) {
        count(e.getMessage());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = false)
    public void onServerCommand(ServerCommandEvent e) {
        count(e.getCommand());
    }

    void count(String line) {
        String s = line.trim();
        if (s.startsWith("/")) s = s.substring(1);
        if (s.isEmpty()) return;
        String label = s.split(" ")[0].toLowerCase();
        if (label.contains(":")) label = label.substring(label.indexOf(':') + 1);
        String plugin = null;
        String name = label;
        PluginCommand pc = Bukkit.getPluginCommand(label);
        if (pc != null) {
            plugin = pc.getPlugin().getName();
            name = pc.getName().toLowerCase();
        }
        String key = (plugin == null ? "" : plugin) + "\u0000" + name;
        AtomicInteger n = commands.get(key);
        if (n == null) {
            commands.putIfAbsent(key, new AtomicInteger());
            n = commands.get(key);
        }
        n.incrementAndGet();
    }

    private void registerPluginEvents() {
        if (eventsRegistered) return;
        eventsRegistered = true;
        for (final Plugin p : Bukkit.getPluginManager().getPlugins()) {
            if (p == harness) continue;
            File jar = jarOf(p.getClass());
            if (jar == null || !jar.isFile()) continue;
            try {
                JarFile file = new JarFile(jar);
                try {
                    Enumeration<JarEntry> entries = file.entries();
                    while (entries.hasMoreElements()) {
                        String n = entries.nextElement().getName();
                        if (!n.endsWith(".class") || n.contains("$") || n.startsWith("META-INF")) continue;
                        try {
                            Class<?> c = Class.forName(n.substring(0, n.length() - 6).replace('/', '.'), false, p.getClass().getClassLoader());
                            if (!Event.class.isAssignableFrom(c) || Modifier.isAbstract(c.getModifiers())) continue;
                            Method handlers = c.getMethod("getHandlerList");
                            if (!(handlers.invoke(null) instanceof HandlerList)) continue;
                            @SuppressWarnings("unchecked") final Class<? extends Event> ec = (Class<? extends Event>) c;
                            final String key = p.getName() + "\u0000" + c.getSimpleName();
                            events.put(key, new AtomicInteger());
                            Bukkit.getPluginManager().registerEvent(ec, this, EventPriority.MONITOR, new EventExecutor() {
                                public void execute(Listener l, Event e) {
                                    if (ec.isInstance(e)) events.get(key).incrementAndGet();
                                }
                            }, harness, false);
                        } catch (Throwable ignored) {
                        }
                    }
                } finally {
                    file.close();
                }
            } catch (Throwable ignored) {
            }
        }
    }

    Map<String, Object> snapshot(boolean reset) {
        registerPluginEvents();
        List<Map<String, Object>> cmds = new ArrayList<Map<String, Object>>();
        for (Map.Entry<String, AtomicInteger> e : commands.entrySet()) {
            int uses = reset ? e.getValue().getAndSet(0) : e.getValue().get();
            if (uses == 0) continue;
            String[] k = e.getKey().split("\u0000", -1);
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("name", k[1]);
            m.put("plugin", k[0].isEmpty() ? null : k[0]);
            m.put("uses", uses);
            cmds.add(m);
        }
        List<Map<String, Object>> evs = new ArrayList<Map<String, Object>>();
        for (Map.Entry<String, AtomicInteger> e : events.entrySet()) {
            int fired = reset ? e.getValue().getAndSet(0) : e.getValue().get();
            if (fired == 0) continue;
            String[] k = e.getKey().split("\u0000", -1);
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("name", k[1]);
            m.put("plugin", k[0]);
            m.put("fired", fired);
            evs.add(m);
        }
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("commands", cmds);
        out.put("events", evs);
        return out;
    }

    private static File jarOf(Class<?> cls) {
        try {
            return new File(cls.getProtectionDomain().getCodeSource().getLocation().toURI());
        } catch (Throwable e) {
            return null;
        }
    }
}
