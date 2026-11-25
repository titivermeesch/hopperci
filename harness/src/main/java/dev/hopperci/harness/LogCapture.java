package dev.hopperci.harness;

import org.bukkit.Bukkit;
import org.bukkit.plugin.Plugin;

import java.io.PrintWriter;
import java.io.StringWriter;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.logging.Handler;
import java.util.logging.Level;
import java.util.logging.LogRecord;
import java.util.logging.Logger;

/**
 * Pushes every WARN+ log record to the test runner, attributed to a plugin where possible. Talks to Log4j only
 * through reflection (servers ship anything from 2.0-beta9 to 2.2x); falls back to a java.util.logging handler.
 */
final class LogCapture {
    private static final String APPENDER_NAME = "HopperHarnessCapture";

    private final HarnessServer server;
    private Object rootLogger;
    private Object appender;
    private Handler julHandler;
    String mode = "none";

    LogCapture(HarnessServer server) {
        this.server = server;
    }

    void install() {
        try {
            installLog4j();
            mode = "log4j";
        } catch (Throwable t) {
            julHandler = new JulHandler();
            Logger.getLogger("").addHandler(julHandler);
            mode = "jul";
        }
    }

    void uninstall() {
        try {
            if (appender != null && rootLogger != null) {
                for (Method m : rootLogger.getClass().getMethods()) {
                    if (m.getName().equals("removeAppender") && m.getParameterTypes().length == 1) {
                        m.invoke(rootLogger, appender);
                        break;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        if (julHandler != null) Logger.getLogger("").removeHandler(julHandler);
    }

    private void installLog4j() throws Exception {
        ClassLoader loader = Bukkit.class.getClassLoader();
        Class<?> logManager = Class.forName("org.apache.logging.log4j.LogManager", true, loader);
        Object root = logManager.getMethod("getRootLogger").invoke(null);
        Class<?> appenderType = Class.forName("org.apache.logging.log4j.core.Appender", true, root.getClass().getClassLoader());
        Object proxy = Proxy.newProxyInstance(appenderType.getClassLoader(), new Class<?>[]{appenderType}, (p, method, args) -> {
            switch (method.getName()) {
                case "append":
                    try {
                        handleLog4j(args[0]);
                    } catch (Throwable ignored) {
                    }
                    return null;
                case "getName":
                    return APPENDER_NAME;
                case "isStarted":
                    return true;
                case "isStopped":
                    return false;
                case "ignoreExceptions":
                    return true;
                case "hashCode":
                    return System.identityHashCode(p);
                case "equals":
                    return p == args[0];
                case "toString":
                    return APPENDER_NAME;
                case "getState":
                    return lifeCycleState(method.getReturnType());
                default:
                    Class<?> r = method.getReturnType();
                    if (r == boolean.class) return false;
                    if (r.isPrimitive() && r != void.class) return 0;
                    return null;
            }
        });
        Method add = null;
        for (Method m : root.getClass().getMethods()) {
            if (m.getName().equals("addAppender") && m.getParameterTypes().length == 1 && m.getParameterTypes()[0].isAssignableFrom(appenderType)) add = m;
        }
        if (add == null) throw new IllegalStateException("root logger has no addAppender");
        add.invoke(root, proxy);
        rootLogger = root;
        appender = proxy;
    }

    private static Object lifeCycleState(Class<?> enumType) {
        if (!enumType.isEnum()) return null;
        for (Object c : enumType.getEnumConstants()) if (((Enum<?>) c).name().equals("STARTED")) return c;
        return null;
    }

    private void handleLog4j(Object event) throws Exception {
        String level = String.valueOf(invoke(event, "getLevel"));
        if (!isWarnOrWorse(level)) return;
        Object loggerName = invoke(event, "getLoggerName");
        Object message = invoke(event, "getMessage");
        String text = message == null ? "" : String.valueOf(invoke(message, "getFormattedMessage"));
        Throwable thrown = (Throwable) invoke(event, "getThrown");
        push(level, loggerName == null ? "" : loggerName.toString(), text, thrown);
    }

    private static Object invoke(Object target, String name) throws Exception {
        Method m = target.getClass().getMethod(name);
        m.setAccessible(true);
        return m.invoke(target);
    }

    private static boolean isWarnOrWorse(String level) {
        return level.equals("WARN") || level.equals("ERROR") || level.equals("FATAL");
    }

    private void push(String level, String loggerName, String message, Throwable thrown) {
        String plugin = attribute(loggerName, thrown);
        if (HarnessPlugin.NAME.equals(plugin) || loggerName.equals(HarnessPlugin.NAME)) return;
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("level", level);
        data.put("logger", loggerName);
        data.put("message", message);
        data.put("thrown", thrown == null ? null : stackTrace(thrown));
        data.put("plugin", plugin);
        data.put("tick", Threads.tick());
        server.push("log", data);
    }

    static String attribute(String loggerName, Throwable thrown) {
        Plugin[] plugins = Bukkit.getPluginManager().getPlugins();
        if (thrown != null) {
            for (Throwable t = thrown; t != null; t = t.getCause()) {
                for (StackTraceElement frame : t.getStackTrace()) {
                    String cls = frame.getClassName();
                    for (Plugin p : plugins) {
                        String pkg = packageOf(p);
                        if (pkg != null && cls.startsWith(pkg)) return p.getName();
                    }
                }
                if (t.getCause() == t) break;
            }
        }
        for (Plugin p : plugins) {
            if (p.getName().equalsIgnoreCase(loggerName)) return p.getName();
        }
        return null;
    }

    private static String packageOf(Plugin plugin) {
        String main = plugin.getClass().getName();
        int dot = main.lastIndexOf('.');
        return dot <= 0 ? null : main.substring(0, dot + 1);
    }

    private static String stackTrace(Throwable t) {
        StringWriter sw = new StringWriter();
        t.printStackTrace(new PrintWriter(sw));
        return sw.toString();
    }

    private final class JulHandler extends Handler {
        @Override
        public void publish(LogRecord record) {
            try {
                if (record.getLevel().intValue() < Level.WARNING.intValue()) return;
                String level = record.getLevel().intValue() >= Level.SEVERE.intValue() ? "ERROR" : "WARN";
                String message = record.getMessage();
                if (record.getParameters() != null && message != null) {
                    try {
                        message = java.text.MessageFormat.format(message, record.getParameters());
                    } catch (IllegalArgumentException ignored) {
                    }
                }
                String name = record.getLoggerName() == null ? "" : record.getLoggerName();
                push(level, name, message == null ? "" : message, record.getThrown());
            } catch (Throwable ignored) {
            }
        }

        @Override
        public void flush() {}

        @Override
        public void close() {}
    }
}
