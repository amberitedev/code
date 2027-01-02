package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;

/**
 * Minecraft asks OSHI about the computer for its crash reports. Windows refuses a sandbox some of the ways that OSHI
 * asks, which it can do without, but it warns about each. OSHI 7 has settings for most, and is otherwise made to go on
 * as it does after its warning. The class loader of a server's libraries can't find our classes, so this uses none.
 */
public class HardwareTransformation {
    private static final String OLD = "oshi/util/platform/windows/";
    private static final String NEW = "oshi/ffm/util/platform/windows/";
    private static final String WMI = "com/sun/jna/platform/win32/COM/";

    public static void register(TransformerMap transformerMap) {
        set("oshi.os.windows.perfos.disabled", "true");
        set("oshi.os.windows.perfproc.disabled", "true");
        set("oshi.os.windows.perfdisk.disabled", "true");
        set("oshi.os.windows.hkeyperfdata", "false");

        // Only warns
        transformerMap.registerMethod(OLD + "WmiQueryHandler", "handleComException",
                "(L" + WMI + "WbemcliUtil$WmiQuery;L" + WMI + "COMException;)V", (it, isStatic) -> {
                    it.add(new InsnNode(Opcodes.RETURN));
                    Transformation.addFrame(it);
                    return true;
                });
        // An empty map is its answer when Windows has none
        transformerMap.registerMethod(OLD + "PerfCounterQuery", "queryValues",
                "(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/String;)Ljava/util/Map;", (it, isStatic) -> {
                    it.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/util/Collections", "emptyMap",
                            "()Ljava/util/Map;"));
                    it.add(new InsnNode(Opcodes.ARETURN));
                    Transformation.addFrame(it);
                    return true;
                });
        // The time now without the uptime, and not what the event log says
        transformerMap.registerMethod(NEW + "Advapi32UtilFFM", "querySystemBootTime", "()J", (it, isStatic) -> {
            it.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/System", "currentTimeMillis", "()J"));
            it.add(new LdcInsnNode(1000L));
            it.add(new InsnNode(Opcodes.LDIV));
            it.add(new MethodInsnNode(Opcodes.INVOKESTATIC, NEW + "Kernel32UtilFFM", "querySystemUptime", "()J"));
            it.add(new InsnNode(Opcodes.LSUB));
            it.add(new InsnNode(Opcodes.LRETURN));
            Transformation.addFrame(it);
            return true;
        });
    }

    private static void set(String name, String value) {
        if (System.getProperty(name) == null) {
            System.setProperty(name, value);
        }
    }
}
