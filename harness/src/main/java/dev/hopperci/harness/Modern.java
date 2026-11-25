package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.ServerTickManager;
import org.bukkit.block.Block;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;

/** APIs that do not exist on old servers. Only called behind a Compat feature check. */
final class Modern {
    private Modern() {}

    static String blockData(Block b) {
        return b.getBlockData().getAsString();
    }

    static Object tick(Threads threads, String action, int count) throws Exception {
        final ServerTickManager ticks = Bukkit.getServerTickManager();
        switch (action) {
            case "freeze":
                return threads.global(call(() -> ticks.setFrozen(true)));
            case "unfreeze":
                return threads.global(call(() -> ticks.setFrozen(false)));
            case "sprint":
                return threads.global(() -> ticks.requestGameToSprint(Math.max(1, count)));
            case "step": {
                boolean stepped = threads.global(() -> ticks.stepGameIfFrozen(Math.max(1, count)));
                if (!stepped) throw new IllegalStateException("server is not frozen; use tick freeze first");
                long deadline = System.currentTimeMillis() + 10_000L + count * 100L;
                while (threads.global(ticks::isStepping)) {
                    if (System.currentTimeMillis() > deadline) throw new IllegalStateException("timed out while stepping");
                    Thread.sleep(10);
                }
                return null;
            }
            default:
                throw new IllegalArgumentException("unknown tick action: " + action);
        }
    }

    private static Callable<Object> call(Runnable r) {
        return () -> {
            r.run();
            return null;
        };
    }
}
