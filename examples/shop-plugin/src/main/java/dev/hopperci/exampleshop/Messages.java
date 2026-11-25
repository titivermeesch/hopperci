package dev.hopperci.exampleshop;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.FileConfiguration;

final class Messages {
    private final FileConfiguration config;

    Messages(FileConfiguration config) {
        this.config = config;
    }

    void send(CommandSender to, String key, Object... placeholders) {
        String text = config.getString("messages." + key, key);
        for (int i = 0; i + 1 < placeholders.length; i += 2) {
            text = text.replace("{" + placeholders[i] + "}", String.valueOf(placeholders[i + 1]));
        }
        to.sendMessage(Component.text(config.getString("prefix", ""), NamedTextColor.GOLD)
                .append(Component.text(text, NamedTextColor.WHITE)));
    }
}
