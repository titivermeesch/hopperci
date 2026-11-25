package dev.hopperci.clock;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.util.Calendar;

/** The wall clock plugin code sees: real time plus an offset the harness can change. */
public final class HopperClock {
    private static volatile long offset;
    private static volatile long startOffset;

    private HopperClock() {}

    static void init(long startMillis) {
        startOffset = startMillis == Long.MIN_VALUE ? 0 : startMillis - System.currentTimeMillis();
        offset = startOffset;
    }

    public static long currentTimeMillis() {
        return System.currentTimeMillis() + offset;
    }

    public static void set(long millis) {
        offset = millis - System.currentTimeMillis();
    }

    public static void advance(long millis) {
        offset += millis;
    }

    public static void reset() {
        offset = startOffset;
    }

    public static Clock clock() {
        return new Shifted(ZoneId.of("UTC"));
    }

    public static Clock clockDefaultZone() {
        return new Shifted(ZoneId.systemDefault());
    }

    public static Clock clock(ZoneId zone) {
        return new Shifted(zone);
    }

    public static Calendar calendar(Calendar c) {
        c.setTimeInMillis(currentTimeMillis());
        return c;
    }

    static final class Shifted extends Clock {
        private final ZoneId zone;

        Shifted(ZoneId zone) {
            this.zone = zone;
        }

        public ZoneId getZone() {
            return zone;
        }

        public Clock withZone(ZoneId z) {
            return new Shifted(z);
        }

        public long millis() {
            return currentTimeMillis();
        }

        public Instant instant() {
            return Instant.ofEpochMilli(currentTimeMillis());
        }
    }
}
