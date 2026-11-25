package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;

import java.lang.management.GarbageCollectorMXBean;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryUsage;
import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.Callable;

/** Server performance numbers for load tests. Each call reports the ticks since the previous call. */
final class Metrics {
    private static final int RING = 1200;

    private final long[] tickStarts = new long[RING];
    private volatile int tickCount = 0;
    private static final class Cursor {
        int lastReportedTick = 0;
        long lastCpuNanos = -1;
        long lastWall = -1;
    }

    private final Map<String, Cursor> cursors = new java.util.HashMap<String, Cursor>();

    Metrics(Plugin plugin) {
        Runnable onTick = new Runnable() {
            public void run() {
                tickStarts[tickCount % RING] = System.nanoTime();
                tickCount++;
            }
        };
        if (Threads.FOLIA) FoliaThreads.repeatGlobal(plugin, onTick);
        else Bukkit.getScheduler().runTaskTimer(plugin, onTick, 1L, 1L);
    }

    synchronized Map<String, Object> sample(Threads threads, String stream) throws Exception {
        Cursor c = cursors.get(stream);
        if (c == null) {
            c = new Cursor();
            cursors.put(stream, c);
        }
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        int now = tickCount;
        int from = Math.max(c.lastReportedTick, now - RING + 1);
        c.lastReportedTick = now;
        out.put("tick", Threads.tick());

        int n = now - from;
        if (n >= 2) {
            double maxGapMs = 0;
            long first = tickStarts[from % RING];
            long last = tickStarts[(now - 1) % RING];
            for (int i = from + 1; i < now; i++) {
                double gap = (tickStarts[i % RING] - tickStarts[(i - 1) % RING]) / 1e6;
                if (gap > maxGapMs) maxGapMs = gap;
            }
            double seconds = (last - first) / 1e9;
            out.put("tps", seconds > 0 ? Math.min(20.0, (n - 1) / seconds) : null);
            out.put("maxTickGapMs", round(maxGapMs));
        } else {
            out.put("tps", null);
            out.put("maxTickGapMs", null);
        }
        out.put("ticks", n);
        out.put("paperTps", paperTps());
        tickTimes(out, n);

        MemoryUsage heap = ManagementFactory.getMemoryMXBean().getHeapMemoryUsage();
        out.put("heapUsedMb", mb(heap.getUsed()));
        out.put("heapCommittedMb", mb(heap.getCommitted()));
        out.put("heapMaxMb", mb(heap.getMax()));
        out.put("nonHeapUsedMb", mb(ManagementFactory.getMemoryMXBean().getNonHeapMemoryUsage().getUsed()));

        long gcCount = 0, gcMs = 0;
        for (GarbageCollectorMXBean gc : ManagementFactory.getGarbageCollectorMXBeans()) {
            gcCount += Math.max(0, gc.getCollectionCount());
            gcMs += Math.max(0, gc.getCollectionTime());
        }
        out.put("gcCount", gcCount);
        out.put("gcMs", gcMs);
        out.put("threads", ManagementFactory.getThreadMXBean().getThreadCount());
        cpu(out, c);

        if (!Threads.FOLIA) {
            Map<String, Object> counts = threads.global(new Callable<Map<String, Object>>() {
                public Map<String, Object> call() {
                    Map<String, Object> c = new LinkedHashMap<String, Object>();
                    int entities = 0, chunks = 0;
                    for (World w : Bukkit.getWorlds()) {
                        entities += w.getEntities().size();
                        chunks += w.getLoadedChunks().length;
                    }
                    c.put("entities", entities);
                    c.put("chunks", chunks);
                    c.put("players", Camera.countWithout(Bukkit.getOnlinePlayers()));
                    return c;
                }
            });
            out.putAll(counts);
        } else {
            out.put("entities", null);
            out.put("chunks", null);
            out.put("players", Camera.countWithout(Bukkit.getOnlinePlayers()));
        }
        return out;
    }

    /** Paper keeps the duration of the last 100 ticks; report the ones since the previous sample. */
    private static void tickTimes(Map<String, Object> out, int sinceTicks) {
        long[] times = null;
        try {
            Method m = Bukkit.getServer().getClass().getMethod("getTickTimes");
            times = (long[]) m.invoke(Bukkit.getServer());
        } catch (Throwable ignored) {
        }
        if (times == null || times.length == 0 || Threads.FOLIA) {
            out.put("msptAvg", null);
            out.put("msptP95", null);
            out.put("msptMax", null);
            return;
        }
        int cur = Threads.tick();
        int count = Math.max(1, Math.min(times.length, sinceTicks));
        double[] ms = new double[count];
        for (int i = 0; i < count; i++) {
            int idx = Math.floorMod(cur - 1 - i, times.length);
            ms[i] = times[idx] / 1e6;
        }
        java.util.Arrays.sort(ms);
        double sum = 0;
        for (double v : ms) sum += v;
        out.put("msptAvg", round(sum / count));
        out.put("msptP95", round(ms[Math.min(count - 1, (int) Math.ceil(count * 0.95) - 1)]));
        out.put("msptMax", round(ms[count - 1]));
    }

    private static Object paperTps() {
        try {
            Method m = Bukkit.getServer().getClass().getMethod("getTPS");
            double[] tps = (double[]) m.invoke(Bukkit.getServer());
            return tps.length > 0 ? round(Math.min(20.0, tps[0])) : null;
        } catch (Throwable e) {
            return null;
        }
    }

    private static void cpu(Map<String, Object> out, Cursor c) {
        Object os = ManagementFactory.getOperatingSystemMXBean();
        Double process = null, system = null;
        Integer cores = Runtime.getRuntime().availableProcessors();
        try {
            Method cpuTime = Class.forName("com.sun.management.OperatingSystemMXBean").getMethod("getProcessCpuTime");
            long cpuNanos = (Long) cpuTime.invoke(os);
            long wall = System.nanoTime();
            if (c.lastCpuNanos >= 0 && wall > c.lastWall) {
                process = round(100.0 * (cpuNanos - c.lastCpuNanos) / (wall - c.lastWall));
            }
            c.lastCpuNanos = cpuNanos;
            c.lastWall = wall;
        } catch (Throwable ignored) {
        }
        for (String name : new String[] {"getCpuLoad", "getSystemCpuLoad"}) {
            try {
                Method m = Class.forName("com.sun.management.OperatingSystemMXBean").getMethod(name);
                double v = (Double) m.invoke(os);
                if (v >= 0) {
                    system = round(v * 100);
                    break;
                }
            } catch (Throwable ignored) {
            }
        }
        out.put("cpuProcessPct", process);
        out.put("cpuSystemPct", system);
        out.put("cores", cores);
    }

    private static double mb(long bytes) {
        return bytes < 0 ? -1 : Math.round(bytes / 1048576.0 * 10) / 10.0;
    }

    private static double round(double v) {
        return Math.round(v * 100) / 100.0;
    }
}
