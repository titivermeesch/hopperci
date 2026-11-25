package dev.hopperci.harness;

import org.bukkit.plugin.java.JavaPlugin;

import java.io.IOException;

public final class HarnessPlugin extends JavaPlugin {
    public static final String NAME = "HopperHarness";
    static final int DEFAULT_PORT = 25580;

    private HarnessServer server;
    private LogCapture logCapture;
    private EventCapture eventCapture;

    @Override
    public void onLoad() {
        // Install log capture as early as possible so errors from other plugins' onLoad/onEnable are buffered
        // and delivered to the first client.
        server = new HarnessServer(getLogger());
        logCapture = new LogCapture(server);
        logCapture.install();
    }

    @Override
    public void onEnable() {
        Threads threads = new Threads(this);
        eventCapture = new EventCapture(this, server);
        Ops ops = new Ops(this, threads, eventCapture);
        server.setOps(ops);

        int port = port();
        String host = host();
        try {
            server.start(host, port);
            getLogger().info("Listening on " + host + ":" + port + (Threads.FOLIA ? " (Folia)" : "") + ", log capture: " + logCapture.mode);
        } catch (IOException e) {
            getLogger().severe("Could not open harness port " + port + ": " + e.getMessage());
            return;
        }

        // Runs on the first server tick, after every plugin has been enabled and the server is "Done".
        threads.runLaterGlobal(server::markReady);
    }

    @Override
    public void onDisable() {
        if (logCapture != null) logCapture.uninstall();
        if (eventCapture != null) eventCapture.unsubscribeAll();
        if (server != null) server.stop();
    }

    private static String host() {
        String value = System.getProperty("hopper.harness.host");
        if (value == null || value.trim().isEmpty()) value = System.getenv("HOPPER_HARNESS_HOST");
        return value == null || value.trim().isEmpty() ? "127.0.0.1" : value.trim();
    }

    private static int port() {
        String value = System.getProperty("hopper.harness.port");
        if (value == null || value.trim().isEmpty()) value = System.getenv("HOPPER_HARNESS_PORT");
        if (value == null || value.trim().isEmpty()) return DEFAULT_PORT;
        try {
            return Integer.parseInt(value.trim());
        } catch (NumberFormatException e) {
            return DEFAULT_PORT;
        }
    }
}
