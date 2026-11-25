package dev.hopperci.harness;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.scoreboard.Objective;
import org.bukkit.scoreboard.Team;

import java.util.ArrayList;
import java.util.List;

/** Adventure text APIs (Paper only). Only called behind Compat.ADVENTURE checks, so Spigot never loads this class. */
final class Adventure {
    private Adventure() {}

    static boolean isComponent(Object o) {
        return o instanceof Component;
    }

    static String plain(Object component) {
        if (component == null) return null;
        return PlainTextComponentSerializer.plainText().serialize((Component) component);
    }

    static String displayName(ItemMeta meta) {
        return meta.hasDisplayName() ? plain(meta.displayName()) : null;
    }

    static List<String> lore(ItemMeta meta) {
        List<String> out = new ArrayList<>();
        List<Component> lines = meta.lore();
        if (lines != null) for (Component c : lines) out.add(plain(c));
        return out;
    }

    static void setDisplayName(ItemMeta meta, String name) {
        meta.displayName(Component.text(name));
    }

    static String customName(Entity e) {
        return plain(e.customName());
    }

    static String teamText(Team team, String entry) {
        return plain(team.prefix()) + entry + plain(team.suffix());
    }

    static String objectiveTitle(Objective objective) {
        return plain(objective.displayName());
    }

    static CommandSender captureSender(List<String> output) {
        return Bukkit.createCommandSender(c -> output.add(Convert.stripLegacy(plain(c))));
    }

}
