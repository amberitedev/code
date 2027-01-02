package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.MethodInsnNode;

/**
 * Minecraft asks OSHI about the computer for its crash reports. Windows refuses a sandbox two of the ways that OSHI
 * asks, which it can do without, but it warns about each.
 */
public class HardwareTransformation {
    private static final String OSHI = "oshi/util/platform/windows/";
    private static final String WMI = "com/sun/jna/platform/win32/COM/";

    public static void register(TransformerMap transformerMap) {
        // Only warns. OSHI then goes on with no answer
        transformerMap.registerMethod(OSHI + "WmiQueryHandler", "handleComException",
                "(L" + WMI + "WbemcliUtil$WmiQuery;L" + WMI + "COMException;)V", (it, isStatic) -> {
                    it.add(new InsnNode(Opcodes.RETURN));
                    Transformation.addFrame(it);
                    return true;
                });
        // An empty map is its answer when Windows has none. The class loader of a server's libraries can't find ours
        transformerMap.registerMethod(OSHI + "PerfCounterQuery", "queryValues",
                "(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/String;)Ljava/util/Map;", (it, isStatic) -> {
                    it.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/util/Collections", "emptyMap",
                            "()Ljava/util/Map;"));
                    it.add(new InsnNode(Opcodes.ARETURN));
                    Transformation.addFrame(it);
                    return true;
                });
    }
}
