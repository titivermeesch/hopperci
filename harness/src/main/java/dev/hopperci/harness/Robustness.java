package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.permissions.Permission;
import org.bukkit.plugin.Plugin;
import org.bukkit.scheduler.BukkitTask;

import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Ops for soak and fuzz tests: forced GC, per-plugin listener/task counts, players kept alive after quitting. */
final class Robustness implements Listener {
    private static final class Quit {
        final String name;
        final WeakReference<Player> ref;
        final long at;

        Quit(Player p) {
            name = p.getName();
            ref = new WeakReference<Player>(p);
            at = System.currentTimeMillis();
        }
    }

    private final List<Quit> quits = new ArrayList<Quit>();

    Robustness(Plugin plugin) {
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) {
        synchronized (quits) {
            quits.add(new Quit(e.getPlayer()));
            if (quits.size() > 5000) quits.remove(0);
        }
    }

    Map<String, Object> gc() throws InterruptedException {
        for (int i = 0; i < 3; i++) {
            System.gc();
            Thread.sleep(150);
        }
        MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("heapUsedMb", Math.round(heap.getUsed() / 1048576.0 * 10) / 10.0);
        out.put("heapMaxMb", Math.round(heap.getMax() / 1048576.0 * 10) / 10.0);
        return out;
    }

    Map<String, Object> pluginStats(String name) {
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        Plugin p = name == null ? null : Bukkit.getPluginManager().getPlugin(name);
        out.put("listeners", p == null ? null : HandlerList.getRegisteredListeners(p).size());
        Integer tasks = null;
        if (p != null && !Threads.FOLIA) {
            try {
                int n = 0;
                for (BukkitTask t : Bukkit.getScheduler().getPendingTasks()) if (t.getOwner() == p) n++;
                tasks = n;
            } catch (Throwable ignored) {
            }
        }
        out.put("tasks", tasks);
        out.put("threads", ManagementFactory.getThreadMXBean().getThreadCount());
        return out;
    }

    Map<String, Object> leakCheck(long minAgeMs, boolean reset) throws InterruptedException {
        gc();
        long now = System.currentTimeMillis();
        List<String> leaked = new ArrayList<String>();
        int tracked = 0;
        synchronized (quits) {
            for (Iterator<Quit> it = quits.iterator(); it.hasNext(); ) {
                Quit q = it.next();
                if (now - q.at < minAgeMs) continue;
                tracked++;
                if (q.ref.get() != null) leaked.add(q.name);
                else it.remove();
            }
            if (reset) quits.clear();
        }
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("tracked", tracked);
        out.put("leaked", leaked);
        return out;
    }

    List<Map<String, Object>> permissionDefaults(String name) {
        List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
        Plugin p = Bukkit.getPluginManager().getPlugin(name);
        if (p == null) return out;
        for (Permission perm : p.getDescription().getPermissions()) {
            Map<String, Object> m = new LinkedHashMap<String, Object>();
            m.put("name", perm.getName());
            m.put("default", perm.getDefault().name().toLowerCase());
            out.add(m);
        }
        return out;
    }
}
