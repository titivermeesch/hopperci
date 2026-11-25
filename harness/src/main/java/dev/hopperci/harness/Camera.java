package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.Plugin;

import java.lang.reflect.Method;
import java.util.Collections;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

/** The screenshot camera: a real client that watches tests as an invisible spectator. */
final class Camera implements Listener {
    static final Set<String> NAMES = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    /** camera name -> the player it follows. A spectator sees the world through that player's eyes but not their
     * menus or chat, so the camera mirrors those: it opens the same menu and gets the same chat lines. */
    private static final Map<String, String> FOLLOWING = new ConcurrentHashMap<String, String>();

    private final Plugin plugin;

    Camera(Plugin plugin) {
        this.plugin = plugin;
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    static boolean is(Player p) {
        return p != null && NAMES.contains(p.getName().toLowerCase(Locale.ROOT));
    }

    static int countWithout(java.util.Collection<? extends Player> players) {
        int n = 0;
        for (Player p : players) if (!is(p)) n++;
        return n;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) {
        final Player joined = e.getPlayer();
        for (Player other : Bukkit.getOnlinePlayers()) {
            if (other == joined) continue;
            if (is(other)) hide(joined, other);
            if (is(joined)) hide(other, joined);
        }
        if (is(joined)) {
            e.setJoinMessage(null);
            joined.setGameMode(GameMode.SPECTATOR);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) {
        if (is(e.getPlayer())) {
            e.setQuitMessage(null);
            FOLLOWING.remove(e.getPlayer().getName());
        }
    }

    void follow(Player cam, Player target) {
        if (target == null) FOLLOWING.remove(cam.getName());
        else FOLLOWING.put(cam.getName(), target.getName());
    }

    private java.util.List<Player> watching(org.bukkit.entity.HumanEntity target) {
        java.util.List<Player> out = new java.util.ArrayList<Player>();
        for (Map.Entry<String, String> f : FOLLOWING.entrySet()) {
            if (!f.getValue().equals(target.getName())) continue;
            Player cam = Bukkit.getPlayerExact(f.getKey());
            if (cam != null) out.add(cam);
        }
        return out;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onOpen(InventoryOpenEvent e) {
        if (!(e.getPlayer() instanceof Player) || is((Player) e.getPlayer())) return;
        final org.bukkit.inventory.Inventory top = e.getInventory();
        for (final Player cam : watching(e.getPlayer())) {
            // the same Inventory object, so the camera sees items change while the player clicks
            later(cam, new Runnable() {
                public void run() {
                    cam.openInventory(top);
                }
            });
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onClose(InventoryCloseEvent e) {
        if (!(e.getPlayer() instanceof Player) || is((Player) e.getPlayer())) return;
        for (final Player cam : watching(e.getPlayer())) {
            later(cam, new Runnable() {
                public void run() {
                    cam.closeInventory();
                }
            });
        }
    }

    static void say(Player cam, String json, String text) {
        if (json != null) {
            try {
                cam.spigot().sendMessage(net.md_5.bungee.chat.ComponentSerializer.parse(json));
                return;
            } catch (Throwable ignored) {
                // old server or a component the API can't read
            }
        }
        if (text != null) cam.sendMessage(text);
    }

    /** Run on the camera's thread on the next tick, without blocking the event. */
    private void later(Player cam, Runnable task) {
        if (Threads.FOLIA) {
            final Runnable t = task;
            FoliaThreads.entity(plugin, cam, new java.util.concurrent.Callable<Object>() {
                public Object call() {
                    t.run();
                    return null;
                }
            });
        } else Bukkit.getScheduler().runTask(plugin, task);
    }

    void mark(Player cam) {
        NAMES.add(cam.getName().toLowerCase(Locale.ROOT));
        cam.setGameMode(GameMode.SPECTATOR);
        for (Player other : Bukkit.getOnlinePlayers()) if (other != cam) hide(other, cam);
    }

    private void hide(Player viewer, Player hidden) {
        try {
            Method m = Player.class.getMethod("hidePlayer", Plugin.class, Player.class);
            m.invoke(viewer, plugin, hidden);
        } catch (NoSuchMethodException e) {
            viewer.hidePlayer(hidden);
        } catch (Exception ignored) {
        }
    }
}
