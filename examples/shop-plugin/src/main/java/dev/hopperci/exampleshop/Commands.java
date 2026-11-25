package dev.hopperci.exampleshop;

import org.bukkit.Bukkit;
import org.bukkit.OfflinePlayer;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

final class Commands implements CommandExecutor {
    private final Balances balances;
    private final Messages messages;
    private final Shop shop;

    Commands(Balances balances, Messages messages, Shop shop) {
        this.balances = balances;
        this.messages = messages;
        this.shop = shop;
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        switch (command.getName()) {
            case "balance" -> balance(sender, args);
            case "pay" -> {
                return pay(sender, args);
            }
            case "eco" -> {
                return eco(sender, args);
            }
            case "shop" -> {
                if (sender instanceof Player player) shop.open(player);
                else messages.send(sender, "players-only");
            }
            case "shopstorage" -> {
                String rows = "";
                try {
                    if (balances.describe().startsWith("mysql")) rows = ", " + balances.countRows() + " rows";
                } catch (java.sql.SQLException e) {
                    rows = ", " + e.getMessage();
                }
                sender.sendMessage("storage: " + balances.describe() + rows);
            }
            default -> {
                return false;
            }
        }
        return true;
    }

    private void balance(CommandSender sender, String[] args) {
        if (args.length == 0) {
            if (!(sender instanceof Player player)) {
                messages.send(sender, "players-only");
                return;
            }
            messages.send(sender, "balance", "amount", balances.get(player.getUniqueId()));
            return;
        }
        // Second bug, kept on purpose: looking up an offline player throws a NullPointerException.
        Player target = Bukkit.getPlayerExact(args[0]);
        messages.send(sender, "balance-other", "player", target.getName(), "amount", balances.get(target.getUniqueId()));
    }

    private boolean pay(CommandSender sender, String[] args) {
        if (!(sender instanceof Player player)) {
            messages.send(sender, "players-only");
            return true;
        }
        if (args.length != 2) return false;
        Player target = Bukkit.getPlayerExact(args[0]);
        if (target == null) {
            messages.send(sender, "player-not-found", "player", args[0]);
            return true;
        }
        if (target.equals(player)) {
            messages.send(sender, "pay-self");
            return true;
        }
        Long amount = parse(sender, args[1]);
        if (amount == null) return true;
        // BUG (deliberate): negative amounts are not rejected, so "/pay bob -50" takes 50 coins from bob.
        if (balances.get(player.getUniqueId()) < amount) {
            messages.send(sender, "not-enough", "amount", amount);
            return true;
        }
        balances.add(player.getUniqueId(), -amount);
        balances.add(target.getUniqueId(), amount);
        messages.send(sender, "paid", "player", target.getName(), "amount", amount);
        messages.send(target, "received", "player", player.getName(), "amount", amount);
        return true;
    }

    private boolean eco(CommandSender sender, String[] args) {
        if (args.length != 3) return false;
        @SuppressWarnings("deprecation")
        OfflinePlayer target = Bukkit.getOfflinePlayer(args[1]);
        Long amount = parse(sender, args[2]);
        if (amount == null) return true;
        switch (args[0].toLowerCase()) {
            case "give" -> balances.add(target.getUniqueId(), amount);
            case "take" -> balances.add(target.getUniqueId(), -amount);
            case "set" -> balances.set(target.getUniqueId(), amount);
            default -> {
                return false;
            }
        }
        messages.send(sender, "eco-done", "player", args[1], "amount", balances.get(target.getUniqueId()));
        return true;
    }

    private Long parse(CommandSender sender, String value) {
        try {
            return Long.parseLong(value);
        } catch (NumberFormatException e) {
            messages.send(sender, "not-a-number", "value", value);
            return null;
        }
    }
}
