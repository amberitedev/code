package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;

/**
 * Before 1.13 {@code save-all flush} writes chunks beside the thread that always does. When both go
 * for the last chunk, that thread crashes: no chunk is saved from then on, and the server never stops.
 * Makes them take turns, as Paper does.
 */
final class ChunkWriterTransformer implements ClassFileTransformer {
    private static final byte[] WRITES_CHUNKS =
            "ThreadedAnvilChunkStorage ({}): All chunks are saved".getBytes(StandardCharsets.UTF_8);

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null || !ServerTransformer.contains(bytes, WRITES_CHUNKS)) {
            return null;
        }
        try {
            ClassReader reader = new ClassReader(bytes);
            ClassNode node = new ClassNode();
            reader.accept(node, 0);
            boolean changed = false;
            for (MethodNode method : node.methods) {
                if (method.desc.equals("()Z") && takesFirst(method)) {
                    method.access |= Opcodes.ACC_SYNCHRONIZED;
                    changed = true;
                }
            }
            if (!changed) {
                return null;
            }
            ClassWriter writer = new ClassWriter(reader, 0);
            node.accept(writer);
            return writer.toByteArray();
        } catch (Throwable error) {
            Saving.misfit("could not change " + name + ": " + error);
            return null;
        }
    }

    /** Whether it takes the next chunk to write out of a map, after a look whether there is one. */
    private static boolean takesFirst(MethodNode method) {
        return calls(method, "java/util/Map", "isEmpty") && calls(method, "java/util/Iterator", "next");
    }

    private static boolean calls(MethodNode method, String owner, String name) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof MethodInsnNode
                    && ((MethodInsnNode) instruction).owner.equals(owner)
                    && ((MethodInsnNode) instruction).name.equals(name)) {
                return true;
            }
        }
        return false;
    }
}
