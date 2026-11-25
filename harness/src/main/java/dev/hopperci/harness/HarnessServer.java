package dev.hopperci.harness;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.logging.Logger;

/** Line-delimited JSON over TCP, bound to 127.0.0.1 unless HOPPER_HARNESS_HOST says otherwise. */
final class HarnessServer {
    static final Gson GSON = new GsonBuilder().serializeNulls().disableHtmlEscaping().create();
    private static final int BACKLOG_LIMIT = 500;

    private final Logger logger;
    private final List<Client> clients = new CopyOnWriteArrayList<>();
    private final ExecutorService pool = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "hopper-harness-op");
        t.setDaemon(true);
        return t;
    });
    /** Pushes sent before any client connected (startup errors matter most), flushed to the first client. */
    private final Deque<String> backlog = new ArrayDeque<>();
    private boolean backlogFlushed;

    private Ops ops;
    private ServerSocket socket;
    private volatile boolean ready;
    private volatile boolean running;

    HarnessServer(Logger logger) {
        this.logger = logger;
    }

    void setOps(Ops ops) {
        this.ops = ops;
    }

    void start(String host, int port) throws IOException {
        socket = new ServerSocket(port, 50, InetAddress.getByName(host));
        running = true;
        Thread accept = new Thread(this::acceptLoop, "hopper-harness-accept");
        accept.setDaemon(true);
        accept.start();
    }

    void stop() {
        running = false;
        try {
            if (socket != null) socket.close();
        } catch (IOException ignored) {
        }
        for (Client c : clients) c.close();
        clients.clear();
        pool.shutdownNow();
    }

    void markReady() {
        ready = true;
        push("ready", new JsonObject());
    }

    void push(String type, Object data) {
        JsonObject msg = new JsonObject();
        msg.addProperty("push", type);
        msg.add("data", data instanceof JsonElement ? (JsonElement) data : GSON.toJsonTree(data));
        String line = GSON.toJson(msg);
        synchronized (this) {
            if (!backlogFlushed) {
                if (type.equals("ready")) return; // sent on connect instead
                if (backlog.size() >= BACKLOG_LIMIT) backlog.removeFirst();
                backlog.addLast(line);
                return;
            }
        }
        for (Client c : clients) c.send(line);
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket s = socket.accept();
                s.setTcpNoDelay(true);
                Client client = new Client(s);
                synchronized (this) {
                    clients.add(client);
                    if (!backlogFlushed) {
                        backlogFlushed = true;
                        for (String line : backlog) client.send(line);
                        backlog.clear();
                    }
                }
                if (ready) client.send("{\"push\":\"ready\",\"data\":{}}");
                Thread reader = new Thread(() -> readLoop(client), "hopper-harness-client");
                reader.setDaemon(true);
                reader.start();
            } catch (IOException e) {
                if (running) logger.warning("accept failed: " + e.getMessage());
            }
        }
    }

    private void readLoop(Client client) {
        try (BufferedReader in = new BufferedReader(new InputStreamReader(client.socket.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = in.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                String request = line;
                pool.submit(() -> handle(client, request));
            }
        } catch (IOException ignored) {
            // client went away
        } finally {
            clients.remove(client);
            client.close();
        }
    }

    private void handle(Client client, String line) {
        JsonObject response = new JsonObject();
        try {
            JsonObject request = new JsonParser().parse(line).getAsJsonObject();
            JsonElement id = request.get("id");
            response.add("id", id);
            String op = request.has("op") ? request.get("op").getAsString() : null;
            if (op == null) throw new IllegalArgumentException("missing op");
            JsonObject args = request.has("args") && request.get("args").isJsonObject() ? request.getAsJsonObject("args") : new JsonObject();
            Object result = ops.handle(op, args);
            response.addProperty("ok", true);
            response.add("result", GSON.toJsonTree(result));
        } catch (Throwable t) {
            response.addProperty("ok", false);
            String message = t.getMessage();
            response.addProperty("error", message == null || message.trim().isEmpty() ? t.getClass().getSimpleName() : message);
        }
        client.send(GSON.toJson(response));
    }

    private static final class Client {
        final Socket socket;
        private final OutputStream out;

        Client(Socket socket) throws IOException {
            this.socket = socket;
            this.out = socket.getOutputStream();
        }

        synchronized void send(String line) {
            try {
                out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                out.flush();
            } catch (IOException e) {
                close();
            }
        }

        void close() {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }
}
