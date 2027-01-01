package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.FieldInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;

/**
 * Minecraft 1.16 to 1.18.2 sometimes never starts. While it loads its data, each of its threads takes
 * what it finished out of one set, which is not made for more than one thread. When two do that at
 * once the set may never get empty, and Minecraft waits for that forever. Gives it a set that is made for it.
 */
final class LoadingTransformer implements ClassFileTransformer {
    private static final String SETS = "com/google/common/collect/Sets";
    private static final byte[] UNSAFE = "newHashSet".getBytes(StandardCharsets.UTF_8);
    private static final String TAKES = "(Ljava/util/concurrent/Executor;Ljava/util/concurrent/Executor;";
    private static final String TAKES_LAST = "Ljava/util/concurrent/CompletableFuture;)V";

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null || !ServerTransformer.contains(bytes, UNSAFE)) {
            return null;
        }
        try {
            return hook(bytes);
        } catch (Throwable error) {
            System.err.println("[copal-run] Did not check " + name + ", so Minecraft 1.16 to 1.18.2 may hang while it starts: " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        boolean changed = false;
        for (MethodNode method : node.methods) {
            if (!method.name.equals("<init>")
                    || !method.desc.startsWith(TAKES)
                    || !method.desc.endsWith(TAKES_LAST)) {
                continue;
            }
            for (AbstractInsnNode instruction : method.instructions.toArray()) {
                if (makesSet(instruction) && isKept(node, instruction.getNext())) {
                    MethodInsnNode call = (MethodInsnNode) instruction;
                    call.name = "newConcurrentHashSet";
                    call.desc = "(Ljava/lang/Iterable;)Ljava/util/Set;";
                    changed = true;
                }
            }
        }
        if (!changed) {
            return null;
        }
        ClassWriter writer = new ClassWriter(reader, 0);
        node.accept(writer);
        return writer.toByteArray();
    }

    private static boolean makesSet(AbstractInsnNode instruction) {
        if (!(instruction instanceof MethodInsnNode)) {
            return false;
        }
        MethodInsnNode call = (MethodInsnNode) instruction;
        return call.owner.equals(SETS)
                && call.name.equals("newHashSet")
                && call.desc.equals("(Ljava/lang/Iterable;)Ljava/util/HashSet;");
    }

    private static boolean isKept(ClassNode node, AbstractInsnNode next) {
        return next != null
                && next.getOpcode() == Opcodes.PUTFIELD
                && ((FieldInsnNode) next).owner.equals(node.name)
                && ((FieldInsnNode) next).desc.equals("Ljava/util/Set;");
    }
}
