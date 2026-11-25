package dev.hopperci.harness;

import com.google.gson.JsonObject;

import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.Map;

/** Talks to the hopper-clock java agent, which plugin code reads its wall clock from. */
final class ClockOps {
    private ClockOps() {}

    static Object handle(JsonObject args) throws Exception {
        Class<?> clock;
        try {
            clock = Class.forName("dev.hopperci.clock.HopperClock", true, null);
        } catch (ClassNotFoundException e) {
            throw new IllegalStateException("clock control is off: add clock to hopper.yml or a test so Hopper starts the server with its clock agent");
        }
        String action = args.has("action") ? args.get("action").getAsString() : "get";
        if ("set".equals(action)) {
            clock.getMethod("set", long.class).invoke(null, args.get("millis").getAsLong());
        } else if ("advance".equals(action)) {
            clock.getMethod("advance", long.class).invoke(null, args.get("millis").getAsLong());
        } else if ("reset".equals(action)) {
            clock.getMethod("reset").invoke(null);
        } else if (!"get".equals(action)) {
            throw new IllegalArgumentException("unknown clock action: " + action);
        }
        Method now = clock.getMethod("currentTimeMillis");
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("millis", now.invoke(null));
        return out;
    }
}
