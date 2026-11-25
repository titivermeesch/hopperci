package dev.hopperci.exampleshop;

import org.bukkit.plugin.java.JavaPlugin;

public final class ExampleShop extends JavaPlugin {
    private Balances balances;
    private Messages messages;
    private Shop shop;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        messages = new Messages(getConfig());
        balances = new Balances(this);
        balances.load();
        shop = new Shop(this, balances, messages);
        getServer().getPluginManager().registerEvents(shop, this);

        Commands commands = new Commands(balances, messages, shop);
        for (String name : new String[]{"balance", "pay", "eco", "shop", "shopstorage"}) {
            getCommand(name).setExecutor(commands);
        }
    }

    @Override
    public void onDisable() {
        if (balances != null) balances.save();
    }
}
