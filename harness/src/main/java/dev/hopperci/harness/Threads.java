package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.plugin.Plugin;

import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;

/** Runs work on the thread that owns the game state: the main thread, or the right Folia region. */
final class Threads {
    static final boolean FOLIA = Compat.hasClass("io.papermc.paper.threadedregions.RegionizedServer");
    static final long TIMEOUT_SECONDS = 10;

    private static final AtomicInteger OWN_TICK = new AtomicInteger();
    private static volatile boolean countingOwnTicks;

    private final Plugin plugin;

    Threads(Plugin plugin) {
        this.plugin = plugin;
        if (FOLIA) {
            FoliaThreads.countTicks(plugin, OWN_TICK);
            countingOwnTicks = true;
        } else if (!Compat.CURRENT_TICK) {
            Bukkit.getScheduler().runTaskTimer(plugin, OWN_TICK::incrementAndGet, 1L, 1L);
            countingOwnTicks = true;
        }
    }

    static int tick() {
        if (FOLIA || countingOwnTicks || !Compat.CURRENT_TICK) return OWN_TICK.get();
        return Bukkit.getCurrentTick();
    }

    <T> T global(Callable<T> task) throws Exception {
        if (FOLIA) return await(FoliaThreads.global(plugin, task));
        if (Bukkit.isPrimaryThread()) return task.call();
        return await(Bukkit.getScheduler().callSyncMethod(plugin, task));
    }

    <T> T entity(Entity entity, Callable<T> task) throws Exception {
        if (FOLIA) return await(FoliaThreads.entity(plugin, entity, task));
        return global(task);
    }

    <T> T region(Location location, Callable<T> task) throws Exception {
        if (FOLIA) return await(FoliaThreads.region(plugin, location, task));
        return global(task);
    }

    void runLaterGlobal(Runnable task) {
        if (FOLIA) FoliaThreads.runLater(plugin, task);
        else Bukkit.getScheduler().runTask(plugin, task);
    }

    static <T> void complete(CompletableFuture<T> future, Callable<T> task) {
        try {
            future.complete(task.call());
        } catch (Throwable t) {
            future.completeExceptionally(t);
        }
    }

    static <T> T await(Future<T> future) throws Exception {
        try {
            return future.get(TIMEOUT_SECONDS, TimeUnit.SECONDS);
        } catch (TimeoutException e) {
            future.cancel(false);
            throw new TimeoutException("timed out after " + TIMEOUT_SECONDS + "s waiting for the server thread");
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof Exception) throw (Exception) cause;
            throw new RuntimeException(cause);
        }
    }
}
