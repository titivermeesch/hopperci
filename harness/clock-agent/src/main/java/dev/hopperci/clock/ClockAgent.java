package dev.hopperci.clock;

import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

import java.lang.instrument.ClassFileTransformer;
import java.lang.instrument.Instrumentation;
import java.security.ProtectionDomain;

/**
 * Rewrites wall-clock reads in plugin classes (System.currentTimeMillis, java.time now(), Clock.system*,
 * new Date(), Calendar.getInstance()) to go through HopperClock. Server classes keep real time, so tick timing
 * and the watchdog are untouched.
 */
public final class ClockAgent {
    private static final String HC = "dev/hopperci/clock/HopperClock";
    private static final String[] NOW_TYPES = {
        "java/time/Instant", "java/time/LocalDateTime", "java/time/LocalDate", "java/time/LocalTime",
        "java/time/ZonedDateTime", "java/time/OffsetDateTime", "java/time/OffsetTime", "java/time/Year",
        "java/time/YearMonth", "java/time/MonthDay",
    };

    private ClockAgent() {}

    public static void premain(String arg, Instrumentation inst) {
        long start = Long.MIN_VALUE;
        if (arg != null && !arg.trim().isEmpty()) start = Long.parseLong(arg.trim());
        HopperClock.init(start);
        inst.addTransformer(new ClassFileTransformer() {
            public byte[] transform(ClassLoader loader, String name, Class<?> redefined, ProtectionDomain pd, byte[] bytes) {
                if (loader == null || name == null || !isPluginLoader(loader)) return null;
                if (name.startsWith("dev/hopperci/clock/") || name.startsWith("dev/hopperci/harness/")) return null;
                try {
                    return rewrite(bytes);
                } catch (Throwable t) {
                    return null;
                }
            }
        });
    }

    private static boolean isPluginLoader(ClassLoader loader) {
        for (Class<?> c = loader.getClass(); c != null; c = c.getSuperclass()) {
            if (c.getName().contains("Plugin")) return true;
        }
        return false;
    }

    static byte[] rewrite(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        final boolean[] changed = {false};
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            public MethodVisitor visitMethod(int access, String n, String d, String s, String[] e) {
                return new MethodVisitor(Opcodes.ASM9, super.visitMethod(access, n, d, s, e)) {
                    public void visitMethodInsn(int op, String owner, String m, String desc, boolean itf) {
                        if (op == Opcodes.INVOKESTATIC && owner.equals("java/lang/System") && m.equals("currentTimeMillis")) {
                            changed[0] = true;
                            super.visitMethodInsn(op, HC, "currentTimeMillis", "()J", false);
                            return;
                        }
                        if (op == Opcodes.INVOKESTATIC && m.equals("now") && isNowType(owner)) {
                            String ret = desc.substring(desc.indexOf(')') + 1);
                            if (desc.startsWith("()")) {
                                changed[0] = true;
                                super.visitMethodInsn(Opcodes.INVOKESTATIC, HC, "clockDefaultZone", "()Ljava/time/Clock;", false);
                                super.visitMethodInsn(op, owner, "now", "(Ljava/time/Clock;)" + ret, false);
                                return;
                            }
                            if (desc.startsWith("(Ljava/time/ZoneId;)")) {
                                changed[0] = true;
                                super.visitMethodInsn(Opcodes.INVOKESTATIC, HC, "clock", "(Ljava/time/ZoneId;)Ljava/time/Clock;", false);
                                super.visitMethodInsn(op, owner, "now", "(Ljava/time/Clock;)" + ret, false);
                                return;
                            }
                        }
                        if (op == Opcodes.INVOKESTATIC && owner.equals("java/time/Clock")) {
                            if (m.equals("systemUTC")) {
                                changed[0] = true;
                                super.visitMethodInsn(op, HC, "clock", "()Ljava/time/Clock;", false);
                                return;
                            }
                            if (m.equals("systemDefaultZone")) {
                                changed[0] = true;
                                super.visitMethodInsn(op, HC, "clockDefaultZone", "()Ljava/time/Clock;", false);
                                return;
                            }
                            if (m.equals("system")) {
                                changed[0] = true;
                                super.visitMethodInsn(op, HC, "clock", "(Ljava/time/ZoneId;)Ljava/time/Clock;", false);
                                return;
                            }
                        }
                        if (op == Opcodes.INVOKESPECIAL && owner.equals("java/util/Date") && m.equals("<init>") && desc.equals("()V")) {
                            changed[0] = true;
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, HC, "currentTimeMillis", "()J", false);
                            super.visitMethodInsn(op, owner, "<init>", "(J)V", false);
                            return;
                        }
                        if (op == Opcodes.INVOKESTATIC && owner.equals("java/util/Calendar") && m.equals("getInstance")) {
                            changed[0] = true;
                            super.visitMethodInsn(op, owner, m, desc, itf);
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, HC, "calendar", "(Ljava/util/Calendar;)Ljava/util/Calendar;", false);
                            return;
                        }
                        super.visitMethodInsn(op, owner, m, desc, itf);
                    }
                };
            }
        }, 0);
        return changed[0] ? writer.toByteArray() : null;
    }

    private static boolean isNowType(String owner) {
        for (String t : NOW_TYPES) if (t.equals(owner)) return true;
        return false;
    }
}
