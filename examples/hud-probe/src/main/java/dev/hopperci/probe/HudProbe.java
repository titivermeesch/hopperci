package dev.hopperci.probe;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;

import java.text.SimpleDateFormat;
import java.time.Instant;
import java.time.LocalDate;
import java.util.Calendar;
import java.util.Date;
import java.util.TimeZone;

public final class HudProbe extends JavaPlugin {
    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length == 0) return false;
        Player p = args.length > 1 ? Bukkit.getPlayerExact(args[1]) : null;
        try {
            switch (args[0]) {
                case "bossbar": {
                    Object bar = Bukkit.class.getMethod("createBossBar", String.class, Class.forName("org.bukkit.boss.BarColor"), Class.forName("org.bukkit.boss.BarStyle"), Class.forName("[Lorg.bukkit.boss.BarFlag;"))
                        .invoke(null, "Raid incoming", Enum.valueOf((Class) Class.forName("org.bukkit.boss.BarColor"), "RED"), Enum.valueOf((Class) Class.forName("org.bukkit.boss.BarStyle"), "SOLID"), java.lang.reflect.Array.newInstance(Class.forName("org.bukkit.boss.BarFlag"), 0));
                    bar.getClass().getMethod("setProgress", double.class).invoke(bar, 0.5);
                    bar.getClass().getMethod("addPlayer", Player.class).invoke(bar, p);
                    sender.sendMessage("bossbar shown");
                    return true;
                }
                case "tab":
                    try {
                        p.getClass().getMethod("setPlayerListHeaderFooter", String.class, String.class).invoke(p, "Welcome to Probe", "Players online: " + Bukkit.getOnlinePlayers().size());
                    } catch (NoSuchMethodException old) {
                        Class<?> components = Class.forName("[Lnet.md_5.bungee.api.chat.BaseComponent;");
                        Class<?> text = Class.forName("net.md_5.bungee.api.chat.TextComponent");
                        Object header = text.getMethod("fromLegacyText", String.class).invoke(null, "Welcome to Probe");
                        Object footer = text.getMethod("fromLegacyText", String.class).invoke(null, "Players online: " + Bukkit.getOnlinePlayers().size());
                        p.getClass().getMethod("setPlayerListHeaderFooter", components, components).invoke(p, header, footer);
                    }
                    sender.sendMessage("tab set");
                    return true;
                case "team": {
                    Scoreboard board = Bukkit.getScoreboardManager().getMainScoreboard();
                    Team team = board.getTeam("vip");
                    if (team == null) team = board.registerNewTeam("vip");
                    team.setPrefix("[VIP] ");
                    team.setSuffix(" *");
                    team.addEntry(p.getName());
                    sender.sendMessage("team set");
                    return true;
                }
                case "holo": {
                    World w = Bukkit.getWorlds().get(0);
                    Location at = new Location(w, Double.parseDouble(args[1]), Double.parseDouble(args[2]), Double.parseDouble(args[3]));
                    StringBuilder text = new StringBuilder();
                    for (int i = 4; i < args.length; i++) text.append(i > 4 ? " " : "").append(args[i]);
                    ArmorStand stand = (ArmorStand) w.spawnEntity(at, EntityType.ARMOR_STAND);
                    stand.setVisible(false);
                    stand.setGravity(false);
                    stand.setCustomName(text.toString());
                    stand.setCustomNameVisible(true);
                    sender.sendMessage("holo spawned");
                    return true;
                }
                case "particle": {
                    try {
                        Class<?> particle = Class.forName("org.bukkit.Particle");
                        Object flame = Enum.valueOf((Class) particle, "FLAME");
                        p.getClass().getMethod("spawnParticle", particle, Location.class, int.class).invoke(p, flame, p.getLocation().add(0, 1, 0), 20);
                    } catch (ClassNotFoundException old) {
                        Object spigot = Player.class.getMethod("spigot").invoke(p);
                        Class<?> effect = Class.forName("org.bukkit.Effect");
                        Class.forName("org.bukkit.entity.Player$Spigot").getMethod("playEffect", Location.class, effect, int.class, int.class, float.class, float.class, float.class, float.class, int.class, int.class)
                            .invoke(spigot, p.getLocation().add(0, 1, 0), Enum.valueOf((Class) effect, "FLAME"), 0, 0, 0.3f, 0.3f, 0.3f, 0.01f, 20, 16);
                    }
                    sender.sendMessage("particles sent");
                    return true;
                }
                case "sound": {
                    String name = args.length > 2 ? args[2] : "entity.experience_orb.pickup";
                    p.playSound(p.getLocation(), name, 1f, 1f);
                    sender.sendMessage("sound played");
                    return true;
                }
                case "now": {
                    SimpleDateFormat utc = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss'Z'");
                    utc.setTimeZone(TimeZone.getTimeZone("UTC"));
                    Calendar cal = Calendar.getInstance(TimeZone.getTimeZone("UTC"));
                    sender.sendMessage("millis=" + utc.format(new Date(System.currentTimeMillis())));
                    sender.sendMessage("date=" + utc.format(new Date()));
                    sender.sendMessage("instant=" + Instant.now().toString().substring(0, 19));
                    sender.sendMessage("localdate=" + LocalDate.now(java.time.ZoneOffset.UTC));
                    sender.sendMessage("calendar=" + cal.get(Calendar.YEAR) + "-" + (cal.get(Calendar.MONTH) + 1) + "-" + cal.get(Calendar.DAY_OF_MONTH));
                    return true;
                }
                default:
                    return false;
            }
        } catch (Throwable t) {
            sender.sendMessage("probe " + args[0] + " is not available on this server: " + t);
            return true;
        }
    }
}
