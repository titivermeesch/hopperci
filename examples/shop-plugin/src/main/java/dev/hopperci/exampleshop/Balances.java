package dev.hopperci.exampleshop;

import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.plugin.java.JavaPlugin;

import java.io.File;
import java.io.IOException;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

final class Balances {
    private final JavaPlugin plugin;
    private final File file;
    private final Map<UUID, Long> balances = new HashMap<>();
    private Connection db;

    String describe() {
        try {
            return db != null && db.isValid(2) ? "mysql (connected)" : "yaml";
        } catch (SQLException e) {
            return "mysql (error: " + e.getMessage() + ")";
        }
    }

    long countRows() throws SQLException {
        try (ResultSet rs = db.createStatement().executeQuery("SELECT COUNT(*) FROM balances")) {
            rs.next();
            return rs.getLong(1);
        }
    }

    Balances(JavaPlugin plugin) {
        this.plugin = plugin;
        this.file = new File(plugin.getDataFolder(), "balances.yml");
    }

    long get(UUID player) {
        return balances.getOrDefault(player, 0L);
    }

    void set(UUID player, long amount) {
        balances.put(player, amount);
        save();
    }

    void add(UUID player, long amount) {
        set(player, get(player) + amount);
    }

    void load() {
        if ("mysql".equalsIgnoreCase(plugin.getConfig().getString("storage.type", "yaml"))) {
            String url = "jdbc:mysql://" + plugin.getConfig().getString("storage.host") + ":" + plugin.getConfig().getInt("storage.port")
                    + "/" + plugin.getConfig().getString("storage.database");
            try {
                db = DriverManager.getConnection(url, plugin.getConfig().getString("storage.user"), plugin.getConfig().getString("storage.password"));
                db.createStatement().execute("CREATE TABLE IF NOT EXISTS balances (uuid VARCHAR(36) PRIMARY KEY, amount BIGINT NOT NULL)");
                try (ResultSet rs = db.createStatement().executeQuery("SELECT uuid, amount FROM balances")) {
                    while (rs.next()) balances.put(UUID.fromString(rs.getString(1)), rs.getLong(2));
                }
                plugin.getLogger().info("Connected to MySQL at " + url);
            } catch (SQLException e) {
                throw new IllegalStateException("Could not connect to MySQL at " + url, e);
            }
            return;
        }
        YamlConfiguration yaml = YamlConfiguration.loadConfiguration(file);
        for (String key : yaml.getKeys(false)) {
            balances.put(UUID.fromString(key), yaml.getLong(key));
        }
        migrateFromNames();
    }

    /** Version 0.9 kept balances by player name in coins.yml. */
    private void migrateFromNames() {
        File old = new File(plugin.getDataFolder(), "coins.yml");
        if (!old.exists()) return;
        YamlConfiguration yaml = YamlConfiguration.loadConfiguration(old);
        int n = 0;
        for (String name : yaml.getKeys(false)) {
            balances.put(org.bukkit.Bukkit.getOfflinePlayer(name).getUniqueId(), yaml.getLong(name));
            n++;
        }
        save();
        old.renameTo(new File(plugin.getDataFolder(), "coins.yml.migrated"));
        plugin.getLogger().info("Migrated " + n + " balances from coins.yml");
    }

    void save() {
        if (db != null) {
            try (PreparedStatement st = db.prepareStatement("REPLACE INTO balances (uuid, amount) VALUES (?, ?)")) {
                for (Map.Entry<UUID, Long> e : balances.entrySet()) {
                    st.setString(1, e.getKey().toString());
                    st.setLong(2, e.getValue());
                    st.addBatch();
                }
                st.executeBatch();
            } catch (SQLException e) {
                plugin.getLogger().warning("Could not save balances: " + e.getMessage());
            }
            return;
        }
        YamlConfiguration yaml = new YamlConfiguration();
        balances.forEach((id, amount) -> yaml.set(id.toString(), amount));
        try {
            yaml.save(file);
        } catch (IOException e) {
            plugin.getLogger().warning("Could not save balances: " + e.getMessage());
        }
    }
}
