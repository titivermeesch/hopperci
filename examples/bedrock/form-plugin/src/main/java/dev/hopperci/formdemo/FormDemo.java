package dev.hopperci.formdemo;

import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;
import org.geysermc.cumulus.form.SimpleForm;
import org.geysermc.floodgate.api.FloodgateApi;

public final class FormDemo extends JavaPlugin {
    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!(sender instanceof Player player)) return true;
        if (!FloodgateApi.getInstance().isFloodgatePlayer(player.getUniqueId())) {
            player.sendMessage("Forms are for Bedrock players.");
            return true;
        }
        SimpleForm form = SimpleForm.builder()
                .title("Main menu")
                .content("Pick a mode")
                .button("Survival")
                .button("Creative")
                .validResultHandler(response -> player.sendMessage("You picked " + response.clickedButton().text() + "."))
                .build();
        FloodgateApi.getInstance().sendForm(player.getUniqueId(), form);
        return true;
    }
}
