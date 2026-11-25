package dev.hopperci.harness;

import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemHeldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Set;
import org.bukkit.Material;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Records what real players do, for `hopper record`. The runner polls the buffer. */
final class Recorder implements Listener {
    private final Plugin plugin;
    private final List<Map<String, Object>> buffer = new ArrayList<Map<String, Object>>();
    private final Map<String, Map<String, Object>> lastGui = new HashMap<String, Map<String, Object>>();
    private boolean registered = false;
    private volatile boolean recording = false;

    Recorder(Plugin plugin) {
        this.plugin = plugin;
    }

    Object handle(JsonObject args) {
        String action = args.has("action") ? args.get("action").getAsString() : "poll";
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        if ("start".equals(action)) {
            if (!registered) {
                Bukkit.getPluginManager().registerEvents(this, plugin);
                registered = true;
            }
            synchronized (buffer) {
                buffer.clear();
            }
            recording = true;
        } else if ("stop".equals(action)) {
            recording = false;
            if (registered) {
                HandlerList.unregisterAll(this);
                registered = false;
            }
        }
        synchronized (buffer) {
            out.put("events", new ArrayList<Map<String, Object>>(buffer));
            buffer.clear();
        }
        out.put("recording", recording);
        return out;
    }

    private void add(Player p, String type, Map<String, Object> data) {
        if (!recording) return;
        Map<String, Object> e = new LinkedHashMap<String, Object>();
        e.put("type", type);
        e.put("player", p.getName());
        e.put("at", System.currentTimeMillis());
        Location l = p.getLocation();
        e.put("pos", new double[] {round(l.getX()), round(l.getY()), round(l.getZ())});
        e.put("world", l.getWorld() == null ? null : l.getWorld().getName());
        if (data != null) e.putAll(data);
        synchronized (buffer) {
            buffer.add(e);
        }
    }

    private static double round(double v) {
        return Math.round(v * 10) / 10.0;
    }

    private static Map<String, Object> map(Object... kv) {
        Map<String, Object> m = new LinkedHashMap<String, Object>();
        for (int i = 0; i + 1 < kv.length; i += 2) m.put(String.valueOf(kv[i]), kv[i + 1]);
        return m;
    }

    private static String key(ItemStack item) {
        return item == null ? null : item.getType().name().toLowerCase();
    }

    private static Map<String, Object> blockData(Block b) {
        return map("x", b.getX(), "y", b.getY(), "z", b.getZ(), "block", b.getType().name().toLowerCase());
    }

    private static Inventory top(Object view) {
        return (Inventory) Convert.call(view, "getTopInventory");
    }

    private static String title(Object view) {
        Object t = Convert.call(view, "getTitle");
        return t == null ? null : Convert.stripLegacy(String.valueOf(t));
    }

    private static boolean ownInventory(Object view) {
        InventoryType t = top(view).getType();
        return t == InventoryType.CRAFTING || t == InventoryType.CREATIVE || t == InventoryType.PLAYER;
    }

    private static boolean mainHand(PlayerInteractEvent e) {
        try {
            Object hand = PlayerInteractEvent.class.getMethod("getHand").invoke(e);
            return hand == null || "HAND".equals(String.valueOf(hand));
        } catch (ReflectiveOperationException | RuntimeException ex) {
            return true;
        }
    }

    private static boolean interactable(Block b) {
        try {
            return (Boolean) b.getType().getClass().getMethod("isInteractable").invoke(b.getType());
        } catch (ReflectiveOperationException | RuntimeException ex) {
            return true;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent e) {
        add(e.getPlayer(), "join", null);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onQuit(PlayerQuitEvent e) {
        add(e.getPlayer(), "quit", null);
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void onCommand(PlayerCommandPreprocessEvent e) {
        String msg = e.getMessage().trim();
        if (msg.equalsIgnoreCase("/hopper stop") || msg.equalsIgnoreCase("/hopper:stop")) {
            e.setCancelled(true);
            add(e.getPlayer(), "stop", null);
            e.getPlayer().sendMessage(ChatColor.GREEN + "Hopper: recording stopped, writing the test.");
            return;
        }
        String lower = msg.toLowerCase();
        if (lower.equals("/hopper") || lower.startsWith("/hopper ") || lower.startsWith("/hopper:")) {
            e.setCancelled(true);
            expect(e.getPlayer(), lower.replaceFirst("^/hopper(:\\S*)?\\s*", "").trim());
            return;
        }
        add(e.getPlayer(), "command", map("text", msg));
    }

    private void expect(Player p, String args) {
        String[] a = args.split("\\s+");
        String what = a.length > 1 && "expect".equals(a[0]) ? a[1] : "";
        if ("block".equals(what)) {
            Block b = p.getTargetBlock((Set<Material>) null, 6);
            if (b == null || b.getType() == Material.AIR) {
                p.sendMessage(ChatColor.RED + "Hopper: look at a block within 6 blocks.");
                return;
            }
            add(p, "expect", with(blockData(b), "kind", "block"));
            p.sendMessage(ChatColor.GREEN + "Hopper: will check that " + b.getX() + " " + b.getY() + " " + b.getZ() + " is " + b.getType().name().toLowerCase() + ".");
        } else if ("inventory".equals(what)) {
            Map<String, Integer> counts = new LinkedHashMap<String, Integer>();
            List<ItemStack> all = new ArrayList<ItemStack>();
            for (ItemStack i : p.getInventory().getContents()) all.add(i);
            for (ItemStack i : p.getInventory().getArmorContents()) all.add(i);
            for (ItemStack i : all) {
                if (i == null || i.getType() == Material.AIR) continue;
                String k = i.getType().name().toLowerCase();
                counts.put(k, (counts.containsKey(k) ? counts.get(k) : 0) + i.getAmount());
            }
            add(p, "expect", map("kind", "inventory", "items", counts));
            p.sendMessage(ChatColor.GREEN + "Hopper: will check " + counts.size() + " item types in your inventory.");
        } else if ("chat".equals(what)) {
            add(p, "expect", map("kind", "chat"));
            p.sendMessage(ChatColor.GREEN + "Hopper: will check the last chat message you got (filled in during the replay).");
        } else if ("here".equals(what)) {
            add(p, "expect", map("kind", "here"));
            p.sendMessage(ChatColor.GREEN + "Hopper: will check that you stand near here.");
        } else if ("gui".equals(what)) {
            Map<String, Object> gui = lastGui.get(p.getName());
            if (gui == null) {
                p.sendMessage(ChatColor.RED + "Hopper: open the menu, look at it, close it, then run /hopper expect gui.");
                return;
            }
            add(p, "expect", with(new LinkedHashMap<String, Object>(gui), "kind", "gui"));
            Object items = gui.get("items");
            p.sendMessage(ChatColor.GREEN + "Hopper: will check \"" + gui.get("title") + "\" and the " + ((List<?>) items).size() + " items it showed when you closed it.");
        } else {
            p.sendMessage(ChatColor.YELLOW + "Hopper: /hopper expect block | inventory | chat | here | gui, or /hopper stop");
        }
    }

    private static Map<String, Object> with(Map<String, Object> m, String k, Object v) {
        m.put(k, v);
        return m;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onChat(AsyncPlayerChatEvent e) {
        add(e.getPlayer(), "chat", map("text", e.getMessage()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onOpen(InventoryOpenEvent e) {
        Object view = e.getView();
        if (!(e.getPlayer() instanceof Player) || ownInventory(view)) return;
        add((Player) e.getPlayer(), "open", map("title", title(view), "size", top(view).getSize()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onClose(InventoryCloseEvent e) {
        Object view = e.getView();
        if (!(e.getPlayer() instanceof Player) || ownInventory(view)) return;
        Inventory top = top(view);
        List<Map<String, Object>> items = new ArrayList<Map<String, Object>>();
        for (int i = 0; i < top.getSize(); i++) {
            ItemStack it = top.getItem(i);
            if (it != null && it.getType() != Material.AIR) items.add(Convert.item(it, i));
        }
        lastGui.put(e.getPlayer().getName(), map("title", title(view), "items", items));
        add((Player) e.getPlayer(), "close", map("title", title(view)));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onClick(InventoryClickEvent e) {
        Object view = e.getView();
        if (!(e.getWhoClicked() instanceof Player) || ownInventory(view)) return;
        if (e.getRawSlot() < 0) return;
        String button = e.getClick().isShiftClick() ? "shift" : e.getClick().isRightClick() ? "right" : "left";
        add((Player) e.getWhoClicked(), "click", map("slot", e.getRawSlot(), "button", button, "title", title(view), "item", key(e.getCurrentItem()), "top", e.getRawSlot() < top(view).getSize()));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onPlace(BlockPlaceEvent e) {
        Map<String, Object> m = blockData(e.getBlockPlaced());
        m.put("item", key(e.getItemInHand()));
        add(e.getPlayer(), "place", m);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onBreak(BlockBreakEvent e) {
        add(e.getPlayer(), "break", blockData(e.getBlock()));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onInteract(PlayerInteractEvent e) {
        if (!mainHand(e)) return;
        if (e.getAction() == Action.RIGHT_CLICK_BLOCK && e.getClickedBlock() != null) {
            Map<String, Object> m = blockData(e.getClickedBlock());
            m.put("item", key(e.getItem()));
            m.put("interactable", interactable(e.getClickedBlock()));
            add(e.getPlayer(), "useOn", m);
        } else if (e.getAction() == Action.RIGHT_CLICK_AIR && e.getItem() != null) {
            add(e.getPlayer(), "use", map("item", key(e.getItem())));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onHeld(PlayerItemHeldEvent e) {
        ItemStack item = e.getPlayer().getInventory().getItem(e.getNewSlot());
        add(e.getPlayer(), "hold", map("slot", e.getNewSlot(), "item", key(item)));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDrop(PlayerDropItemEvent e) {
        add(e.getPlayer(), "drop", map("item", key(e.getItemDrop().getItemStack())));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onAttack(EntityDamageByEntityEvent e) {
        if (!(e.getDamager() instanceof Player)) return;
        Entity target = e.getEntity();
        String name = target instanceof Player ? target.getName() : target.getType().name().toLowerCase();
        add((Player) e.getDamager(), "attack", map("target", name, "targetIsPlayer", target instanceof Player));
    }
}
