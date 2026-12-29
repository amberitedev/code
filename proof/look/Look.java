import java.lang.instrument.*;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

/**
 * Only for proving. Says how Minecraft's chunk writer looks when it is loaded, after every agent
 * before this one. Given a number, it also waits that many milliseconds between looking whether
 * there is a chunk and taking it, so what is rare happens all the time.
 */
public class Look {
    public static void premain(String millis, Instrumentation instrumentation) {
        long wait = Long.parseLong(millis);
        instrumentation.addTransformer(new ClassFileTransformer() {
            @Override
            public byte[] transform(ClassLoader l, String name, Class<?> c, ProtectionDomain d, byte[] bytes) {
                if (l == null || !new String(bytes, StandardCharsets.ISO_8859_1).contains("ThreadedAnvilChunkStorage ({}): All chunks are saved")) return null;
                try {
                    ClassReader r = new ClassReader(bytes); ClassNode n = new ClassNode(); r.accept(n, 0);
                    for (MethodNode m : n.methods) {
                        String all = ""; for (AbstractInsnNode i : m.instructions.toArray()) if (i instanceof MethodInsnNode) all += " " + ((MethodInsnNode) i).owner.replaceAll(".*/", "") + "." + ((MethodInsnNode) i).name;
                        if (all.contains("Set.contains") && all.contains("Map.put")) System.err.println("LOOK " + name + "." + m.name + m.desc + " synchronized=" + ((m.access & Opcodes.ACC_SYNCHRONIZED) != 0) + all);
                        if (!m.desc.equals("()Z")) continue;
                        StringBuilder calls = new StringBuilder(); AbstractInsnNode take = null;
                        for (AbstractInsnNode i : m.instructions.toArray()) if (i instanceof MethodInsnNode) {
                            MethodInsnNode k = (MethodInsnNode) i; calls.append(' ').append(k.owner.replaceAll(".*/", "")).append('.').append(k.name);
                            if (k.owner.equals("java/util/Map") && k.name.equals("keySet") && take == null) take = i;
                        }
                        System.err.println("LOOK " + name + "." + m.name + " synchronized=" + ((m.access & Opcodes.ACC_SYNCHRONIZED) != 0) + calls);
                        if (take != null && wait > 0) { InsnList s = new InsnList(); s.add(new LdcInsnNode(wait)); s.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/Thread", "sleep", "(J)V", false)); m.instructions.insertBefore(take, s); }
                    }
                    ClassWriter w = new ClassWriter(r, ClassWriter.COMPUTE_MAXS); n.accept(w); return w.toByteArray();
                } catch (Throwable e) { System.err.println("LOOK failed " + e); return null; }
            }
        });
    }
}
