package dev.hopperci.exampleshop;

import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.plugin.java.JavaPlugin;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

final class Shop implements Listener {
    record Offer(int slot, Material material, String name, long price) {}

    private final Balances balances;
    private final Messages messages;
    private final Map<Integer, Offer> offers = new HashMap<>();

    Shop(JavaPlugin plugin, Balances balances, Messages messages) {
        this.balances = balances;
        this.messages = messages;
        List<Map<?, ?>> items = plugin.getConfig().getMapList("items");
        for (Map<?, ?> item : items) {
            int slot = ((Number) item.get("slot")).intValue();
            Material material = Material.matchMaterial(String.valueOf(item.get("material")));
            String name = String.valueOf(item.get("name"));
            long price = ((Number) item.get("price")).longValue();
            if (material != null) offers.put(slot, new Offer(slot, material, name, price));
        }
    }

    void open(Player player) {
        Holder holder = new Holder();
        Inventory inventory = Bukkit.createInventory(holder, 27, Component.text("Shop"));
        holder.inventory = inventory;
        for (Offer offer : offers.values()) {
            ItemStack icon = new ItemStack(offer.material());
            ItemMeta meta = icon.getItemMeta();
            meta.displayName(Component.text(offer.name(), NamedTextColor.AQUA).decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(Component.text("Price: " + offer.price() + " coins", NamedTextColor.GRAY)));
            icon.setItemMeta(meta);
            inventory.setItem(offer.slot(), icon);
        }
        player.openInventory(inventory);
    }

    @EventHandler
    public void onClick(InventoryClickEvent event) {
        if (!(event.getInventory().getHolder() instanceof Holder)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;
        if (event.getRawSlot() >= event.getInventory().getSize()) return;
        Offer offer = offers.get(event.getRawSlot());
        if (offer != null) buy(player, offer);
    }

    @EventHandler
    public void onDrag(InventoryDragEvent event) {
        if (event.getInventory().getHolder() instanceof Holder) event.setCancelled(true);
    }

    private void buy(Player player, Offer offer) {
        long balance = balances.get(player.getUniqueId());
        if (balance < offer.price()) {
            messages.send(player, "not-enough", "amount", offer.price());
            return;
        }
        ItemStack item = new ItemStack(offer.material());
        ShopPurchaseEvent event = new ShopPurchaseEvent(player, item, offer.price());
        Bukkit.getPluginManager().callEvent(event);
        if (event.isCancelled()) return;

        balances.add(player.getUniqueId(), -offer.price());
        Map<Integer, ItemStack> leftover = player.getInventory().addItem(item);
        leftover.values().forEach(rest -> player.getWorld().dropItem(player.getLocation(), rest));
        messages.send(player, "purchased", "item", offer.name(), "price", offer.price());
    }

    static final class Holder implements InventoryHolder {
        Inventory inventory;

        @Override
        public Inventory getInventory() {
            return inventory;
        }
    }
}
