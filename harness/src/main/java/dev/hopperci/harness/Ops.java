package dev.hopperci.harness;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.OfflinePlayer;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.command.CommandException;
import org.bukkit.command.CommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.permissions.PermissionAttachment;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.plugin.RegisteredServiceProvider;
import org.bukkit.potion.PotionEffect;
import org.bukkit.scoreboard.DisplaySlot;
import org.bukkit.scoreboard.Objective;
import org.bukkit.scoreboard.Score;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.AbstractMap;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.logging.Level;

/** One method per protocol op. See docs/SPEC.md section 1. */
final class Ops {
    private static final int MAX_FILL = 32768;
    private static final long MAX_FILE = 1024 * 1024;

    private final HarnessPlugin plugin;
    private final Threads threads;
    private final EventCapture events;
    private final Metrics metrics;
    private final Camera camera;
    private final Coverage coverage;
    private final Robustness robustness;
    private final Map<UUID, PermissionAttachment> attachments = new ConcurrentHashMap<>();
    private Recorder recorder;

    private synchronized Recorder recorder() {
        if (recorder == null) recorder = new Recorder(plugin);
        return recorder;
    }

    Ops(HarnessPlugin plugin, Threads threads, EventCapture events) {
        this.plugin = plugin;
        this.threads = threads;
        this.events = events;
        this.metrics = new Metrics(plugin);
        this.coverage = new Coverage(plugin);
        this.camera = new Camera(plugin);
        this.robustness = new Robustness(plugin);
    }

    Object handle(String op, final JsonObject args) throws Exception {
        switch (op) {
            case "ping": return ping();
            case "console": {
                coverage.count(str(args, "command"));
                return console(str(args, "command"));
            }
            case "player": return player(str(args, "name"));
            case "permission": return permission(str(args, "player"), str(args, "node"));
            case "setPermission": return setPermission(str(args, "player"), str(args, "node"), bool(args, "value", true));
            case "setOp": return setOp(str(args, "player"), bool(args, "value", true));
            case "block": return block(Convert.location(args.get("location")));
            case "setBlock": return setBlock(Convert.location(args.get("location")), str(args, "type"));
            case "fill": return fill(Convert.location(args.get("from")), Convert.location(args.get("to")), str(args, "type"));
            case "entities": return entities(args);
            case "teleport": return teleport(str(args, "player"), Convert.location(args.get("location")));
            case "give": return give(str(args, "player"), str(args, "type"), args.has("amount") ? args.get("amount").getAsInt() : 1, optStr(args, "name"));
            case "clearInventory": return clearInventory(str(args, "player"));
            case "reset": return reset(args.has("players") ? strings(args.get("players")) : null);
            case "subscribe": return threads.global(() -> events.subscribe(strings(args.get("events"))));
            case "unsubscribeAll": return threads.global(() -> {
                events.unsubscribeAll();
                return empty();
            });
            case "tick": return tick(str(args, "action"), args.has("count") ? args.get("count").getAsInt() : 1);
            case "currentTick": return single("tick", Threads.tick());
            case "placeholder": return placeholder(str(args, "player"), str(args, "text"));
            case "balance": return balance(str(args, "player"));
            case "scoreboard": return scoreboard(str(args, "player"));
            case "pluginInfo": return pluginInfo(str(args, "name"));
            case "readFile": return readFile(str(args, "path"));
            case "record": return threads.global(() -> recorder().handle(args));
            case "holograms": return HudOps.holograms(threads, args);
            case "clock": return ClockOps.handle(args);
            case "coverage": {
                final boolean reset = bool(args, "reset", false);
                return threads.global(new java.util.concurrent.Callable<Object>() {
                    public Object call() {
                        return coverage.snapshot(reset);
                    }
                });
            }
            case "camera": return camera(str(args, "player"), str(args, "action"), optStr(args, "target"), optStr(args, "json"), optStr(args, "text"));
            case "metrics": return metrics.sample(threads, args.has("stream") ? args.get("stream").getAsString() : "default");
            case "gc": return robustness.gc();
            case "pluginStats": {
                final String name = optStr(args, "plugin");
                return threads.global(() -> robustness.pluginStats(name));
            }
            case "leakCheck": return robustness.leakCheck(args.has("minAgeMs") ? args.get("minAgeMs").getAsLong() : 2000L, bool(args, "reset", false));
            case "permissionDefaults": return robustness.permissionDefaults(str(args, "plugin"));
            default: throw new IllegalArgumentException("unknown op: " + op);
        }
    }

    private static Map<String, Object> empty() {
        return new LinkedHashMap<>();
    }

    private static Map<String, Object> single(String key, Object value) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put(key, value);
        return m;
    }

    private Object ping() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("harness", "1");
        out.put("server", Bukkit.getName());
        out.put("serverVersion", Bukkit.getVersion());
        out.put("mcVersion", Compat.minecraftVersion());
        out.put("folia", Threads.FOLIA);
        out.put("tick", Threads.tick());
        List<Map<String, Object>> plugins = new ArrayList<>();
        for (Plugin p : Bukkit.getPluginManager().getPlugins()) {
            Map<String, Object> info = new LinkedHashMap<>();
            info.put("name", p.getName());
            info.put("version", p.getDescription().getVersion());
            info.put("enabled", p.isEnabled());
            plugins.add(info);
        }
        out.put("plugins", plugins);
        return out;
    }

    private Object console(String command) throws Exception {
        final String cmd = command.startsWith("/") ? command.substring(1) : command;
        final List<String> output = Collections.synchronizedList(new ArrayList<String>());
        String error = null;
        boolean success;
        try {
            success = threads.global(() -> Bukkit.dispatchCommand(captureSender(output), cmd));
        } catch (CommandException e) {
            Bukkit.getLogger().log(Level.SEVERE, e.getMessage(), e.getCause() != null ? e.getCause() : e);
            error = e.getMessage();
            success = false;
        }
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("output", new ArrayList<>(output));
        out.put("success", success);
        out.put("error", error);
        return out;
    }

    /** A console-like sender that records feedback: Paper's createCommandSender, else a proxy around the console. */
    private CommandSender captureSender(final List<String> output) {
        CommandSender modern = Compat.captureSender(output);
        if (modern != null) return modern;
        final ConsoleCommandSender console = Bukkit.getConsoleSender();
        InvocationHandler handler = (proxy, method, a) -> {
            String name = method.getName();
            if (name.startsWith("send") && name.contains("Message") && a != null) {
                for (Object arg : a) {
                    if (arg instanceof String) output.add(Convert.stripLegacy((String) arg));
                    else if (arg instanceof String[]) for (String s : (String[]) arg) output.add(Convert.stripLegacy(s));
                    else if (Compat.isComponent(arg)) output.add(Compat.componentText(arg));
                }
                return null;
            }
            return method.invoke(console, a);
        };
        return (CommandSender) Proxy.newProxyInstance(ConsoleCommandSender.class.getClassLoader(),
                new Class<?>[]{ConsoleCommandSender.class}, handler);
    }

    private Object tick(String action, int count) throws Exception {
        if (!Compat.TICK_MANAGER || Threads.FOLIA) throw new IllegalStateException("unsupported");
        try {
            Modern.tick(threads, action, count);
        } catch (UnsupportedOperationException e) {
            throw new IllegalStateException("unsupported");
        }
        return single("tick", Threads.tick());
    }

    private Player online(String name) {
        Player p = Bukkit.getPlayerExact(name);
        if (p == null) throw new IllegalArgumentException("player is not online: " + name);
        return p;
    }

    private Object player(String name) throws Exception {
        final Player p = Bukkit.getPlayerExact(name);
        if (p == null) return null;
        return threads.entity(p, () -> {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("name", p.getName());
            out.put("uuid", p.getUniqueId().toString());
            out.put("online", p.isOnline());
            out.put("op", p.isOp());
            out.put("gameMode", p.getGameMode().name().toLowerCase(java.util.Locale.ROOT));
            out.put("health", p.getHealth());
            out.put("maxHealth", Compat.maxHealth(p));
            out.put("food", p.getFoodLevel());
            out.put("level", p.getLevel());
            out.put("exp", p.getExp());
            out.put("location", Convert.location(p.getLocation()));
            out.put("flying", p.isFlying());
            out.put("inventory", Convert.items(Compat.storageContents(p.getInventory())));
            out.put("armor", Convert.items(p.getInventory().getArmorContents()));
            out.put("heldSlot", p.getInventory().getHeldItemSlot());
            out.put("openInventory", openInventory(p));
            List<Map<String, Object>> effects = new ArrayList<>();
            for (PotionEffect e : p.getActivePotionEffects()) {
                Map<String, Object> eff = new LinkedHashMap<>();
                eff.put("type", Compat.effectKey(e.getType()));
                eff.put("amplifier", e.getAmplifier());
                eff.put("duration", e.getDuration());
                effects.add(eff);
            }
            out.put("effects", effects);
            out.put("scoreboardTags", Compat.scoreboardTags(p));
            return out;
        });
    }

    /** Null when no menu is open: the top inventory is then the player's own crafting grid. */
    private static Object openInventory(Player p) {
        // InventoryView turned from a class into an interface in 1.21, so go through reflection.
        Object view = p.getOpenInventory();
        Inventory top = (Inventory) Convert.call(view, "getTopInventory");
        InventoryType type = top.getType();
        if (type == InventoryType.CRAFTING || type == InventoryType.CREATIVE) return null;
        Map<String, Object> out = new LinkedHashMap<>();
        Object title = Convert.call(view, "getTitle");
        out.put("title", title == null ? null : Convert.stripLegacy(String.valueOf(title)));
        out.put("type", type.name().toLowerCase(java.util.Locale.ROOT));
        out.put("size", top.getSize());
        out.put("items", Convert.items(top.getContents()));
        return out;
    }

    private Object permission(String name, final String node) throws Exception {
        final Player p = online(name);
        return threads.entity(p, () -> {
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("value", p.hasPermission(node));
            out.put("set", p.isPermissionSet(node));
            return out;
        });
    }

    private Object setPermission(String name, final String node, final boolean value) throws Exception {
        final Player p = online(name);
        return threads.entity(p, () -> {
            PermissionAttachment attachment = attachments.get(p.getUniqueId());
            if (attachment == null) {
                attachment = p.addAttachment(plugin);
                attachments.put(p.getUniqueId(), attachment);
            }
            attachment.setPermission(node, value);
            p.recalculatePermissions();
            return empty();
        });
    }

    private Object setOp(String name, final boolean value) throws Exception {
        final Player p = Bukkit.getPlayerExact(name);
        if (p == null) {
            @SuppressWarnings("deprecation") final OfflinePlayer offline = Bukkit.getOfflinePlayer(name);
            threads.global(() -> {
                offline.setOp(value);
                return null;
            });
            return empty();
        }
        return threads.entity(p, () -> {
            p.setOp(value);
            return empty();
        });
    }

    private Object teleport(String name, final Location location) throws Exception {
        final Player p = online(name);
        if (!teleportNow(p, location)) throw new IllegalStateException("teleport was cancelled");
        return empty();
    }

    private Object give(String name, String type, final int amount, final String displayName) throws Exception {
        final Player p = online(name);
        final Material material = Convert.material(type);
        return threads.entity(p, () -> {
            ItemStack stack = new ItemStack(material, amount);
            if (displayName != null) {
                ItemMeta meta = stack.getItemMeta();
                Compat.setDisplayName(meta, displayName);
                stack.setItemMeta(meta);
            }
            Map<Integer, ItemStack> leftover = p.getInventory().addItem(stack);
            for (ItemStack rest : leftover.values()) p.getWorld().dropItem(p.getLocation(), rest);
            return empty();
        });
    }

    private Object clearInventory(String name) throws Exception {
        final Player p = online(name);
        return threads.entity(p, () -> {
            p.getInventory().clear();
            p.setItemOnCursor(null);
            return empty();
        });
    }

    private Object reset(List<String> names) throws Exception {
        List<Player> players = new ArrayList<>();
        if (names == null) {
            for (Player p : Bukkit.getOnlinePlayers()) if (!Camera.is(p)) players.add(p);
        } else for (String n : names) {
            Player p = Bukkit.getPlayerExact(n);
            if (p != null && !Camera.is(p)) players.add(p);
        }
        for (final Player p : players) {
            Location spawn = Convert.defaultWorld().getSpawnLocation().add(0.5, 0, 0.5);
            threads.entity(p, () -> {
                p.closeInventory();
                p.getInventory().clear();
                p.setItemOnCursor(null);
                for (PotionEffect e : p.getActivePotionEffects()) p.removePotionEffect(e.getType());
                p.setGameMode(GameMode.SURVIVAL);
                p.setHealth(Compat.maxHealth(p));
                p.setFoodLevel(20);
                p.setSaturation(5f);
                p.setLevel(0);
                p.setExp(0f);
                p.setFireTicks(0);
                p.setFallDistance(0f);
                p.setOp(false);
                PermissionAttachment attachment = attachments.remove(p.getUniqueId());
                if (attachment != null) p.removeAttachment(attachment);
                p.recalculatePermissions();
                return null;
            });
            teleportNow(p, spawn);
        }
        return empty();
    }

    private Object camera(String name, String action, String target, final String json, final String text) throws Exception {
        if ("expect".equals(action)) {
            Camera.NAMES.add(name.toLowerCase(java.util.Locale.ROOT));
            return empty();
        }
        final Player cam = Bukkit.getPlayerExact(name);
        if (cam == null) throw new IllegalStateException("camera " + name + " is not online");
        if ("hide".equals(action)) {
            threads.global(() -> {
                camera.mark(cam);
                return null;
            });
            return empty();
        }
        if ("release".equals(action)) {
            camera.follow(cam, null);
            threads.entity(cam, () -> {
                cam.setSpectatorTarget(null);
                return null;
            });
            return empty();
        }
        if ("say".equals(action)) {
            threads.entity(cam, () -> {
                Camera.say(cam, json, text);
                return null;
            });
            return empty();
        }
        if (!"spectate".equals(action)) throw new IllegalArgumentException("camera action must be hide, spectate, say or release");
        final Player t = target == null ? null : Bukkit.getPlayerExact(target);
        if (t == null) throw new IllegalStateException("player " + target + " is not on this server");
        threads.entity(cam, () -> {
            cam.setSpectatorTarget(null);
            cam.setGameMode(GameMode.SPECTATOR);
            return null;
        });
        teleportNow(cam, t.getEyeLocation());
        threads.entity(cam, () -> {
            cam.setSpectatorTarget(t);
            return null;
        });
        camera.follow(cam, t);
        return empty();
    }

    private boolean teleportNow(final Player p, final Location location) throws Exception {
        if (Compat.TELEPORT_ASYNC) {
            return threads.entity(p, () -> p.teleportAsync(location)).get(Threads.TIMEOUT_SECONDS, java.util.concurrent.TimeUnit.SECONDS);
        }
        return threads.global(() -> p.teleport(location));
    }

    private Object block(final Location location) throws Exception {
        return threads.region(location, () -> {
            Block b = location.getBlock();
            Map<String, Object> out = new LinkedHashMap<>();
            out.put("type", Convert.key(b.getType()));
            out.put("data", Compat.blockData(b));
            return out;
        });
    }

    private Object setBlock(final Location location, String type) throws Exception {
        final Material material = Convert.material(type);
        if (!material.isBlock()) throw new IllegalArgumentException("not a block: " + type);
        return threads.region(location, () -> {
            Compat.setType(location.getBlock(), material);
            return empty();
        });
    }

    private Object fill(Location from, Location to, String type) throws Exception {
        final Material material = Convert.material(type);
        if (!material.isBlock()) throw new IllegalArgumentException("not a block: " + type);
        if (!from.getWorld().equals(to.getWorld())) throw new IllegalArgumentException("from and to must be in the same world");
        final int x1 = Math.min(from.getBlockX(), to.getBlockX()), x2 = Math.max(from.getBlockX(), to.getBlockX());
        final int y1 = Math.min(from.getBlockY(), to.getBlockY()), y2 = Math.max(from.getBlockY(), to.getBlockY());
        final int z1 = Math.min(from.getBlockZ(), to.getBlockZ()), z2 = Math.max(from.getBlockZ(), to.getBlockZ());
        final long count = (long) (x2 - x1 + 1) * (y2 - y1 + 1) * (z2 - z1 + 1);
        if (count > MAX_FILL) throw new IllegalArgumentException("fill too large: " + count + " blocks (max " + MAX_FILL + ")");
        final World world = from.getWorld();
        // On Folia the area must sit in one region; the region of `from` is used.
        return threads.region(from, () -> {
            for (int x = x1; x <= x2; x++)
                for (int y = y1; y <= y2; y++)
                    for (int z = z1; z <= z2; z++) Compat.setType(world.getBlockAt(x, y, z), material);
            return single("count", count);
        });
    }

    private Object entities(JsonObject args) throws Exception {
        final String type = optStr(args, "type");
        if (args.has("location")) {
            final Location center = Convert.location(args.get("location"));
            final double r = args.has("radius") ? args.get("radius").getAsDouble() : 16;
            return threads.region(center, () -> describe(center.getWorld().getNearbyEntities(center, r, r, r), type, center, r));
        }
        return threads.global(() -> {
            List<Entity> all = new ArrayList<>();
            for (World w : Bukkit.getWorlds()) all.addAll(w.getEntities());
            return describe(all, type, null, 0);
        });
    }

    private static List<Map<String, Object>> describe(Iterable<Entity> entities, String type, Location center, double radius) {
        List<Map<String, Object>> out = new ArrayList<>();
        for (Entity e : entities) {
            String key = Compat.entityKey(e.getType());
            if (type != null && !key.equalsIgnoreCase(type.replace("minecraft:", ""))) continue;
            if (center != null && e.getLocation().distanceSquared(center) > radius * radius) continue;
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("uuid", e.getUniqueId().toString());
            m.put("type", key);
            m.put("name", e.getName());
            m.put("location", Convert.location(e.getLocation()));
            m.put("customName", Compat.customName(e));
            out.add(m);
        }
        return out;
    }

    private Object placeholder(String name, String text) throws Exception {
        Plugin papi = Bukkit.getPluginManager().getPlugin("PlaceholderAPI");
        if (papi == null || !papi.isEnabled()) throw new IllegalStateException("PlaceholderAPI not installed");
        Player online = Bukkit.getPlayerExact(name);
        @SuppressWarnings("deprecation") final OfflinePlayer target = online != null ? online : Bukkit.getOfflinePlayer(name);
        Class<?> api = Class.forName("me.clip.placeholderapi.PlaceholderAPI", true, papi.getClass().getClassLoader());
        final Method set = api.getMethod("setPlaceholders", OfflinePlayer.class, String.class);
        final String input = text;
        Object result = threads.global(() -> set.invoke(null, target, input));
        return single("text", Convert.stripLegacy(String.valueOf(result)));
    }

    private Object balance(String name) throws Exception {
        Plugin vault = Bukkit.getPluginManager().getPlugin("Vault");
        if (vault == null || !vault.isEnabled()) throw new IllegalStateException("Vault not installed");
        Class<?> economy = Class.forName("net.milkbowl.vault.economy.Economy", true, vault.getClass().getClassLoader());
        RegisteredServiceProvider<?> rsp = Bukkit.getServicesManager().getRegistration(economy);
        if (rsp == null) throw new IllegalStateException("no Vault economy provider registered");
        final Object provider = rsp.getProvider();
        Player online = Bukkit.getPlayerExact(name);
        @SuppressWarnings("deprecation") final OfflinePlayer target = online != null ? online : Bukkit.getOfflinePlayer(name);
        final Method getBalance;
        Method m;
        try {
            m = economy.getMethod("getBalance", OfflinePlayer.class);
        } catch (NoSuchMethodException e) {
            m = null;
        }
        if (m != null) {
            getBalance = m;
            Object result = threads.global(() -> getBalance.invoke(provider, target));
            return single("balance", ((Number) result).doubleValue());
        }
        final Method byName = economy.getMethod("getBalance", String.class);
        final String playerName = name;
        Object result = threads.global(() -> byName.invoke(provider, playerName));
        return single("balance", ((Number) result).doubleValue());
    }

    private Object scoreboard(String name) throws Exception {
        final Player p = online(name);
        return threads.entity(p, () -> {
            Scoreboard board = p.getScoreboard();
            Objective objective = board.getObjective(DisplaySlot.SIDEBAR);
            if (objective == null) return null;
            List<Map.Entry<String, Integer>> lines = new ArrayList<>();
            for (String entry : board.getEntries()) {
                Score score = objective.getScore(entry);
                if (!Compat.scoreSet(score)) continue;
                Team team = Compat.entryTeam(board, entry);
                String text = team == null ? entry : Compat.teamText(team, entry);
                lines.add(new AbstractMap.SimpleEntry<>(Convert.stripLegacy(text), score.getScore()));
            }
            lines.sort((a, b) -> Integer.compare(b.getValue(), a.getValue()));
            List<String> out = new ArrayList<>();
            for (Map.Entry<String, Integer> l : lines) out.add(l.getKey());
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("title", Compat.objectiveTitle(objective));
            result.put("lines", out);
            return result;
        });
    }

    private Object pluginInfo(String name) {
        Plugin p = Bukkit.getPluginManager().getPlugin(name);
        if (p == null) throw new IllegalArgumentException("plugin not found: " + name);
        PluginDescriptionFile d = p.getDescription();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("name", p.getName());
        out.put("version", d.getVersion());
        out.put("enabled", p.isEnabled());
        out.put("main", d.getMain());
        out.put("dataFolder", p.getDataFolder().getPath());
        Map<String, Object> commands = new LinkedHashMap<>();
        for (Map.Entry<String, Map<String, Object>> e : d.getCommands().entrySet()) {
            Map<String, Object> c = new LinkedHashMap<>();
            Map<String, Object> v = e.getValue() == null ? Collections.<String, Object>emptyMap() : e.getValue();
            c.put("description", v.get("description") == null ? null : String.valueOf(v.get("description")));
            c.put("usage", v.get("usage") == null ? null : String.valueOf(v.get("usage")));
            Object aliases = v.get("aliases");
            List<String> aliasList = new ArrayList<>();
            if (aliases instanceof List<?>) for (Object a : (List<?>) aliases) aliasList.add(String.valueOf(a));
            else if (aliases != null) aliasList.add(String.valueOf(aliases));
            c.put("aliases", aliasList);
            c.put("permission", v.get("permission") == null ? null : String.valueOf(v.get("permission")));
            commands.put(e.getKey(), c);
        }
        out.put("commands", commands);
        List<String> permissions = new ArrayList<>();
        for (org.bukkit.permissions.Permission perm : d.getPermissions()) permissions.add(perm.getName());
        out.put("permissions", permissions);
        out.put("depend", d.getDepend());
        out.put("softdepend", d.getSoftDepend());
        return out;
    }

    private Object readFile(String path) throws IOException {
        Path root = new File(".").getCanonicalFile().toPath();
        Path target = root.resolve(path).normalize().toFile().getCanonicalFile().toPath();
        if (!target.startsWith(root)) throw new IllegalArgumentException("path escapes the server directory");
        if (!Files.isRegularFile(target)) throw new IllegalArgumentException("file not found: " + path);
        if (Files.size(target) > MAX_FILE) throw new IllegalArgumentException("file larger than 1 MB: " + path);
        return single("content", new String(Files.readAllBytes(target), StandardCharsets.UTF_8));
    }

    private static String str(JsonObject args, String key) {
        JsonElement v = args.get(key);
        if (v == null || v.isJsonNull()) throw new IllegalArgumentException("missing argument: " + key);
        return v.getAsString();
    }

    private static String optStr(JsonObject args, String key) {
        JsonElement v = args.get(key);
        return v == null || v.isJsonNull() ? null : v.getAsString();
    }

    private static boolean bool(JsonObject args, String key, boolean fallback) {
        JsonElement v = args.get(key);
        return v == null || v.isJsonNull() ? fallback : v.getAsBoolean();
    }

    private static List<String> strings(JsonElement json) {
        if (json == null || json.isJsonNull()) throw new IllegalArgumentException("missing list argument");
        List<String> out = new ArrayList<>();
        if (json.isJsonArray()) for (JsonElement e : (JsonArray) json) out.add(e.getAsString());
        else out.add(json.getAsString());
        return out;
    }
}
