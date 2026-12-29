package copal.run.agent;

import java.io.IOException;
import java.io.InputStream;
import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import java.util.ArrayList;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.VarInsnNode;

/**
 * Minecraft writes what mods, maps, scores and raids save right over the old file, so a power cut in
 * the middle loses it. Has it go through {@link SafeWrite} instead. NeoForge does that by itself.
 */
final class SafeWriteTransformer implements ClassFileTransformer {
    private static final String COPIED = "copal$";
    private static final String FILE = "Ljava/io/File;";
    private static final String PATH = "Ljava/nio/file/Path;";

    /** Reads and writes Minecraft's data. Since 1.16 it also opens the file. */
    private static final byte[] WRITES_DATA = "Root tag must be a named compound tag".getBytes(StandardCharsets.UTF_8);
    /** Before that whoever has the data does: up to 1.12, and from 1.13. */
    private static final byte[][] KEEPS_DATA = {
        "idcounts".getBytes(StandardCharsets.UTF_8), "Could not save data {}".getBytes(StandardCharsets.UTF_8),
    };

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null) {
            return null;
        }
        boolean writes = ServerTransformer.contains(bytes, WRITES_DATA);
        if (!writes && !ServerTransformer.contains(bytes, KEEPS_DATA[0]) && !ServerTransformer.contains(bytes, KEEPS_DATA[1])) {
            return null;
        }
        // It saves as it always did then.
        try {
            return hook(bytes, writes);
        } catch (Throwable error) {
            System.err.println("[copal-run] A power cut can damage saved data, could not change " + name + ": " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes, boolean writes) throws IOException {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        boolean changed = false;
        for (MethodNode method : new ArrayList<>(node.methods)) {
            changed |= writes ? wrap(node, method) : redirect(node, method);
        }
        if (!changed) {
            return null;
        }
        copySafeWrite(node);
        // No new branches, so the stack map frames stay as they were.
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        return writer.toByteArray();
    }

    /** Puts a method with the same name around the one that opens a file and compresses data into it. */
    private static boolean wrap(ClassNode node, MethodNode method) {
        String file = method.desc.endsWith(";" + FILE + ")V") ? FILE : PATH;
        boolean isStatic = (method.access & Opcodes.ACC_STATIC) != 0;
        if (!isStatic || !method.desc.matches("\\(L[^;]+;\\Q" + file + "\\E\\)V")) {
            return false;
        }
        String data = method.desc.substring(1, method.desc.length() - file.length() - 2);
        if (!compresses(method, node.name, "(" + data + "Ljava/io/OutputStream;)V")) {
            return false;
        }
        String[] exceptions = method.exceptions.toArray(new String[0]);
        MethodNode wrapper = new MethodNode(method.access, method.name, method.desc, method.signature, exceptions);
        method.name = COPIED + method.name;
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        wrapper.instructions.add(call(node, "start", "(" + file + ")" + file));
        wrapper.instructions.add(call(node, method.name, method.desc));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        wrapper.instructions.add(call(node, "finish", "(" + file + ")V"));
        wrapper.instructions.add(new InsnNode(Opcodes.RETURN));
        node.methods.add(wrapper);
        return true;
    }

    private static boolean compresses(MethodNode method, String owner, String desc) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof MethodInsnNode
                    && ((MethodInsnNode) instruction).owner.equals(owner)
                    && ((MethodInsnNode) instruction).desc.equals(desc)) {
                return true;
            }
        }
        return false;
    }

    /** Changes which file it opens, and puts that in place once everything is written. */
    private static boolean redirect(ClassNode node, MethodNode method) {
        boolean changed = false;
        AbstractInsnNode open = method.instructions.getFirst();
        while ((open = find(open, "java/io/FileOutputStream", "<init>", "(" + FILE + ")V")) != null) {
            AbstractInsnNode file = open.getPrevious();
            if (file.getOpcode() != Opcodes.ALOAD) {
                throw new IllegalStateException("it opens another file");
            }
            // Compressing closes the file. Up to 1.12 the numbers of maps are not compressed.
            AbstractInsnNode written = find(open, null, null, "Ljava/io/OutputStream;)V");
            if (written == null || written.getOpcode() != Opcodes.INVOKESTATIC) {
                written = find(open, "java/io/DataOutputStream", "close", "()V");
            }
            if (written == null) {
                throw new IllegalStateException("it never closes the file");
            }
            method.instructions.insertBefore(open, call(node, "start", "(" + FILE + ")" + FILE));
            method.instructions.insert(written, call(node, "finish", "(" + FILE + ")V"));
            method.instructions.insert(written, file.clone(null));
            open = written;
            changed = true;
        }
        return changed;
    }

    /** The first such call after {@code from}, up to where the next file is opened. */
    private static AbstractInsnNode find(AbstractInsnNode from, String owner, String name, String desc) {
        for (AbstractInsnNode next = from; next != null; next = next.getNext()) {
            if (!(next instanceof MethodInsnNode) || next == from) {
                continue;
            }
            MethodInsnNode call = (MethodInsnNode) next;
            if ((owner == null || call.owner.equals(owner))
                    && (name == null || call.name.equals(name))
                    && call.desc.endsWith(desc)
                    && !(owner == null && call.name.equals("<init>"))) {
                return call;
            }
            if (call.owner.equals("java/io/FileOutputStream") && call.name.equals("<init>")) {
                return null;
            }
        }
        return null;
    }

    private static MethodInsnNode call(ClassNode node, String name, String desc) {
        String copied = name.startsWith(COPIED) ? name : COPIED + name;
        boolean isInterface = (node.access & Opcodes.ACC_INTERFACE) != 0;
        return new MethodInsnNode(Opcodes.INVOKESTATIC, node.name, copied, desc, isInterface);
    }

    private static void copySafeWrite(ClassNode node) throws IOException {
        ClassNode ours = new ClassNode();
        try (InputStream file = SafeWriteTransformer.class.getResourceAsStream("SafeWrite.class")) {
            new ClassReader(file).accept(ours, ClassReader.SKIP_DEBUG);
        }
        for (MethodNode method : ours.methods) {
            if (method.name.equals("<init>")) {
                continue;
            }
            method.access = Opcodes.ACC_PRIVATE | Opcodes.ACC_STATIC | Opcodes.ACC_SYNTHETIC;
            method.name = COPIED + method.name;
            for (AbstractInsnNode instruction : method.instructions.toArray()) {
                if (instruction instanceof MethodInsnNode && ((MethodInsnNode) instruction).owner.equals(ours.name)) {
                    MethodInsnNode call = (MethodInsnNode) instruction;
                    method.instructions.set(call, call(node, call.name, call.desc));
                }
            }
            node.methods.add(method);
        }
    }
}
