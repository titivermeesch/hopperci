package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.plugin.Plugin;

import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;

/** Folia schedulers. Only loaded when Threads.FOLIA is true. */
final class FoliaThreads {
    private FoliaThreads() {}

    static void countTicks(Plugin plugin, AtomicInteger counter) {
        Bukkit.getGlobalRegionScheduler().runAtFixedRate(plugin, t -> counter.incrementAndGet(), 1L, 1L);
    }

    static void repeatGlobal(Plugin plugin, Runnable task) {
        Bukkit.getGlobalRegionScheduler().runAtFixedRate(plugin, t -> task.run(), 1L, 1L);
    }

    static <T> CompletableFuture<T> global(Plugin plugin, Callable<T> task) {
        CompletableFuture<T> future = new CompletableFuture<>();
        Bukkit.getGlobalRegionScheduler().execute(plugin, () -> Threads.complete(future, task));
        return future;
    }

    static <T> CompletableFuture<T> entity(Plugin plugin, Entity entity, Callable<T> task) {
        CompletableFuture<T> future = new CompletableFuture<>();
        boolean scheduled = entity.getScheduler().execute(plugin, () -> Threads.complete(future, task),
                () -> future.completeExceptionally(new IllegalStateException("entity was removed")), 1L);
        if (!scheduled) future.completeExceptionally(new IllegalStateException("entity was removed"));
        return future;
    }

    static <T> CompletableFuture<T> region(Plugin plugin, Location location, Callable<T> task) {
        CompletableFuture<T> future = new CompletableFuture<>();
        Bukkit.getRegionScheduler().execute(plugin, location, () -> Threads.complete(future, task));
        return future;
    }

    static void runLater(Plugin plugin, Runnable task) {
        Bukkit.getGlobalRegionScheduler().run(plugin, t -> task.run());
    }
}
