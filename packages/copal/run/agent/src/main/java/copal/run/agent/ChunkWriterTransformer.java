package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodNode;

/**
 * Before 1.13 {@code save-all flush} writes chunks beside the thread that always does, and that is
 * how {@link Saving} pauses. When both go for the last chunk, that thread crashes: no chunk is saved
 * from then on, and the server never stops. And a chunk that changed while it is being written is
 * not saved again. Has them wait for each other.
 */
final class ChunkWriterTransformer implements ClassFileTransformer {
    private static final String LOGGED = "ThreadedAnvilChunkStorage ({}): All chunks are saved";
    private static final byte[] LOGGED_BYTES = LOGGED.getBytes(StandardCharsets.UTF_8);

    /** Writes one chunk, and says whether there was one. The same in 1.8.8 up to 1.12.2. */
    private static final String WRITES_ONE = "Map.isEmpty File.getName Logger.info"
            + " Map.keySet Set.iterator Iterator.next Set.add Map.remove this(?,?)V Logger.error"
            + " Set.remove Set.remove";
    /** Keeps a chunk for later, unless that same chunk is being written: then it forgets it. */
    private static final String KEEPS_ONE = "Set.contains Map.put ?()? ?(?)V";
    /** From then on Minecraft itself lets only one thread at a time do this. */
    private static final String SINCE_1_13 = "Map.entrySet Set.iterator Iterator.hasNext ";
    /** Paper 1.9.4 to 1.11.2: only one thread gets a chunk, and a newer one stays in the queue. */
    private static final String PAPERS_QUEUE = "ConcurrentLinkedQueue.poll ";

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null || !ServerTransformer.contains(bytes, LOGGED_BYTES)) {
            return null;
        }
        // It saves as it always did then.
        try {
            return hook(bytes);
        } catch (Throwable error) {
            System.err.println("[copal-run] Pausing can crash the chunk writer, did not change " + name + ": " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        MethodNode writesOne = null;
        for (MethodNode method : node.methods) {
            if (!method.desc.equals("()Z") || !logs(method)) {
                continue;
            }
            String calls = Calls.of(node, method);
            if (calls.startsWith(SINCE_1_13) || calls.startsWith(PAPERS_QUEUE)) {
                return null;
            }
            if (writesOne != null) {
                throw new IllegalStateException("two methods write a chunk");
            }
            writesOne = method;
        }
        if (writesOne == null) {
            return null;
        }
        if (!Calls.of(node, writesOne).equals(WRITES_ONE)) {
            throw new IllegalStateException("it calls " + Calls.of(node, writesOne));
        }
        MethodNode keepsOne = null;
        for (MethodNode method : node.methods) {
            // Nothing else may take the same lock, or the two could wait for each other.
            if (isSynchronized(method) || locks(method)) {
                throw new IllegalStateException(method.name + method.desc + " takes a lock");
            }
            if (Calls.of(node, method).equals(KEEPS_ONE)) {
                if (keepsOne != null) {
                    throw new IllegalStateException("two methods keep a chunk");
                }
                keepsOne = method;
            }
        }
        if (keepsOne == null) {
            throw new IllegalStateException("no method keeps a chunk");
        }
        keepsOne.access |= Opcodes.ACC_SYNCHRONIZED;
        writesOne.access |= Opcodes.ACC_SYNCHRONIZED;
        ClassWriter writer = new ClassWriter(reader, 0);
        node.accept(writer);
        return writer.toByteArray();
    }

    private static boolean isSynchronized(MethodNode method) {
        return (method.access & Opcodes.ACC_SYNCHRONIZED) != 0;
    }

    private static boolean logs(MethodNode method) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof LdcInsnNode && LOGGED.equals(((LdcInsnNode) instruction).cst)) {
                return true;
            }
        }
        return false;
    }

    private static boolean locks(MethodNode method) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction.getOpcode() == Opcodes.MONITORENTER) {
                return true;
            }
        }
        return false;
    }
}
