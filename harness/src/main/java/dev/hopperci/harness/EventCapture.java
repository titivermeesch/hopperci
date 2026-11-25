package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.event.Cancellable;
import org.bukkit.event.Event;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.plugin.Plugin;

import java.io.File;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.security.CodeSource;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;

final class EventCapture {
    private static final Set<String> SKIPPED_GETTERS = new HashSet<>(Arrays.asList(
            "getHandlers", "getHandlerList", "getEventName", "isAsynchronous", "isCancelled", "getClass"));

    private final HarnessPlugin plugin;
    private final HarnessServer server;
    private final Listener listener = new Listener() {};
    private final Set<Class<?>> subscribed = ConcurrentHashMap.newKeySet();
    private final Map<Class<?>, List<Method>> getters = new ConcurrentHashMap<>();

    EventCapture(HarnessPlugin plugin, HarnessServer server) {
        this.plugin = plugin;
        this.server = server;
    }

    /** Must be called on the global thread. */
    Map<String, Object> subscribe(List<String> names) {
        List<String> ok = new ArrayList<>();
        List<String> missing = new ArrayList<>();
        for (String name : names) {
            final Class<? extends Event> cls = resolve(name);
            if (cls == null) {
                missing.add(name);
                continue;
            }
            if (subscribed.contains(cls)) {
                ok.add(cls.getName());
                continue;
            }
            try {
                Bukkit.getPluginManager().registerEvent(cls, listener, EventPriority.MONITOR,
                        (l, event) -> onEvent(cls, event), plugin, false);
                subscribed.add(cls);
                ok.add(cls.getName());
            } catch (RuntimeException e) {
                // abstract events without a handler list cannot be listened to directly
                missing.add(name);
            }
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("subscribed", ok);
        out.put("missing", missing);
        return out;
    }

    void unsubscribeAll() {
        HandlerList.unregisterAll(listener);
        subscribed.clear();
    }

    private void onEvent(Class<?> subscribedClass, Event event) {
        // Handler lists are shared with subclasses; only push events of the class that was asked for.
        if (!subscribedClass.isInstance(event)) return;
        try {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("class", event.getClass().getName());
            data.put("name", event.getClass().getSimpleName());
            data.put("tick", Threads.tick());
            data.put("cancelled", event instanceof Cancellable ? (Object) ((Cancellable) event).isCancelled() : null);
            data.put("fields", fields(event));
            server.push("event", data);
        } catch (Throwable ignored) {
            // never break the event pipeline
        }
    }

    private Map<String, Object> fields(Event event) {
        Map<String, Object> out = new LinkedHashMap<>();
        for (Method m : getters.computeIfAbsent(event.getClass(), EventCapture::findGetters)) {
            try {
                String key = fieldName(m.getName());
                if (out.containsKey(key)) continue;
                out.put(key, Convert.value(m.invoke(event)));
            } catch (Throwable ignored) {
                // getter threw, skip it
            }
        }
        return out;
    }

    private static List<Method> findGetters(Class<?> cls) {
        List<Method> out = new ArrayList<>();
        for (Class<?> c = cls; c != null && c != Event.class && Event.class.isAssignableFrom(c); c = c.getSuperclass()) {
            for (Method m : c.getDeclaredMethods()) {
                int mod = m.getModifiers();
                if (!Modifier.isPublic(mod) || Modifier.isStatic(mod) || m.getParameterCount() != 0) continue;
                if (m.getReturnType() == void.class || m.isSynthetic() || m.isBridge()) continue;
                String n = m.getName();
                boolean getter = (n.startsWith("get") && n.length() > 3) || (n.startsWith("is") && n.length() > 2);
                if (!getter || SKIPPED_GETTERS.contains(n)) continue;
                try {
                    m.setAccessible(true);
                } catch (RuntimeException ignored) {
                    continue;
                }
                out.add(m);
            }
        }
        return out;
    }

    private static String fieldName(String getter) {
        String rest = getter.startsWith("get") ? getter.substring(3) : getter.substring(2);
        return Character.toLowerCase(rest.charAt(0)) + rest.substring(1);
    }

    @SuppressWarnings("unchecked")
    private Class<? extends Event> resolve(String name) {
        name = name.trim();
        if (name.contains(".")) {
            for (ClassLoader loader : loaders()) {
                try {
                    Class<?> c = Class.forName(name, false, loader);
                    if (Event.class.isAssignableFrom(c)) return (Class<? extends Event>) c;
                } catch (ClassNotFoundException | LinkageError ignored) {
                }
            }
            return null;
        }
        // Simple name: plugins first (custom events), then the server API.
        for (Plugin p : Bukkit.getPluginManager().getPlugins()) {
            if (!p.isEnabled()) continue;
            Class<? extends Event> c = scan(jarOf(p.getClass()), name, p.getClass().getClassLoader(), null);
            if (c != null) return c;
        }
        ClassLoader apiLoader = Event.class.getClassLoader();
        return scan(jarOf(Event.class), name, apiLoader,
                new String[]{"org/bukkit/event/", "io/papermc/paper/event/", "com/destroystokyo/paper/event/"});
    }

    private List<ClassLoader> loaders() {
        List<ClassLoader> out = new ArrayList<>();
        out.add(Event.class.getClassLoader());
        for (Plugin p : Bukkit.getPluginManager().getPlugins()) out.add(p.getClass().getClassLoader());
        return out;
    }

    @SuppressWarnings("unchecked")
    private static Class<? extends Event> scan(File jar, String simpleName, ClassLoader loader, String[] prefixes) {
        if (jar == null || !jar.isFile()) return null;
        try (JarFile file = new JarFile(jar)) {
            Enumeration<JarEntry> entries = file.entries();
            while (entries.hasMoreElements()) {
                String entry = entries.nextElement().getName();
                if (!entry.endsWith(".class")) continue;
                if (prefixes != null && !startsWithAny(entry, prefixes)) continue;
                String binary = entry.substring(0, entry.length() - 6);
                String simple = binary.substring(binary.lastIndexOf('/') + 1);
                simple = simple.substring(simple.lastIndexOf('$') + 1);
                if (!simple.equals(simpleName)) continue;
                try {
                    Class<?> c = Class.forName(binary.replace('/', '.'), false, loader);
                    if (Event.class.isAssignableFrom(c)) return (Class<? extends Event>) c;
                } catch (ClassNotFoundException | LinkageError ignored) {
                }
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    private static boolean startsWithAny(String s, String[] prefixes) {
        for (String p : prefixes) if (s.startsWith(p)) return true;
        return false;
    }

    private static File jarOf(Class<?> cls) {
        try {
            CodeSource source = cls.getProtectionDomain().getCodeSource();
            if (source == null || source.getLocation() == null) return null;
            return new File(source.getLocation().toURI());
        } catch (Exception e) {
            return null;
        }
    }
}
