package copal.run.agent;

import java.io.IOException;
import java.io.InputStream;
import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.Type;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.FieldInsnNode;
import org.objectweb.asm.tree.FrameNode;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.JumpInsnNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.VarInsnNode;

/**
 * Minecraft writes what mods, maps, scores and raids save right over the old file, so a power cut in
 * the middle loses it. Has it go through {@link SafeWrite} instead. NeoForge does that by itself.
 * Players and the settings of the world do get a new file first, but up to 1.15 that is not forced
 * to the disk before it replaces the old one.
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

    /** The new files of the settings and of a player. Up to 1.15 one class writes both. */
    private static final String NEW_SETTINGS = "level.dat_new";
    private static final String NEW_PLAYER = ".dat.tmp";

    /** Up to 1.20.2, and since. */
    private static final List<String> OPENS = Arrays.asList(
            "FileOutputStream.<init> ", "Files.newOutputStream BufferedOutputStream.<init> ");
    private static final String COMPRESSES = "this(?,OutputStream)V";
    /** Nothing a server saves goes through this one. */
    private static final String WRITES_PLAIN = "DataOutputStream.<init> this(?,DataOutput)V";

    /** From where it opens the file. The numbers of maps are not compressed up to 1.13. */
    private static final List<String> SAVES = Arrays.asList(
            "FileOutputStream.<init> ?(?,OutputStream)V Exception.printStackTrace",
            "FileOutputStream.<init> ?(?,OutputStream)V Exception.printStackTrace ?(Throwable)V",
            "FileOutputStream.<init> ?(?,OutputStream)V Logger.error",
            "FileOutputStream.<init> ?(?,OutputStream)V Logger.error this(Z)V");
    private static final List<String> SAVES_NUMBERS = Arrays.asList(
            "FileOutputStream.<init> DataOutputStream.<init> ?(?,DataOutput)V "
                    + "Exception.printStackTrace Short.shortValue",
            "FileOutputStream.<init> DataOutputStream.<init> ?(?,DataOutput)V "
                    + "Exception.printStackTrace ?(Throwable)V Short.shortValue",
            "FileOutputStream.<init> DataOutputStream.<init> ?(?,DataOutput)V Logger.error");

    /** Writes a new file, and then puts it in the place of the old one. */
    private static final String REPLACES =
            "FileOutputStream.<init> ?(?,OutputStream)V File.exists File.delete File.renameTo ";
    private static final String LOCKS = "FileOutputStream.<init> DataOutputStream.<init> DataOutputStream.writeLong ";
    /** Bukkit gives a new world an id, once. */
    private static final String NAMES =
            "FileOutputStream.<init> DataOutputStream.<init> UUID.getMostSignificantBits DataOutputStream.writeLong ";

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null) {
            return null;
        }
        boolean writes = ServerTransformer.contains(bytes, WRITES_DATA);
        boolean replaces = ServerTransformer.contains(bytes, NEW_SETTINGS.getBytes(StandardCharsets.UTF_8));
        if (!writes
                && !replaces
                && !ServerTransformer.contains(bytes, KEEPS_DATA[0])
                && !ServerTransformer.contains(bytes, KEEPS_DATA[1])) {
            return null;
        }
        // It saves as it always did then.
        try {
            return hook(bytes, writes, replaces);
        } catch (Throwable error) {
            System.err.println("[copal-run] A power cut can damage saved data, could not change " + name + ": " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes, boolean writes, boolean replaces) throws IOException {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        if (replaces && node.methods.stream().noneMatch(method -> names(method, NEW_PLAYER))) {
            throw new IllegalStateException("the players are elsewhere");
        }
        boolean changed = false;
        for (MethodNode method : new ArrayList<>(node.methods)) {
            changed |= writes
                    ? wrap(node, method)
                    : replaces ? force(node, method) : redirect(node, method);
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
        String calls = closed(Calls.of(node, method));
        Type[] takes = Type.getArgumentTypes(method.desc);
        boolean opens = calls.contains("FileOutputStream.<init>")
                || calls.contains("Files.newOutputStream")
                // Or it opens the file in a way that we have never seen.
                || calls.contains("OutputStream") && method.desc.matches("\\(L[^;]+;(" + FILE + "|" + PATH + ")\\)V");
        if (!opens || OPENS.contains(calls.replace(WRITES_PLAIN, ""))) {
            return false;
        }
        boolean isStatic = (method.access & Opcodes.ACC_STATIC) != 0;
        if (!isStatic
                || !OPENS.contains(calls.replace(COMPRESSES, ""))
                || takes.length != 2
                || takes[0].getSort() != Type.OBJECT
                || !method.desc.endsWith(")V")
                || opensAnotherWay(node)
                || uses(method, 1) != 1
                || !isStraight(method.instructions.getFirst(), next(method.instructions.getFirst(), null, null), 1)) {
            throw new IllegalStateException(method.name + method.desc + " calls " + calls);
        }
        String file = takes[1].getDescriptor();
        if (!file.equals(FILE) && !file.equals(PATH)) {
            throw new IllegalStateException(method.name + method.desc + " opens another file");
        }
        String[] exceptions = method.exceptions.toArray(new String[0]);
        MethodNode wrapper = new MethodNode(method.access, method.name, method.desc, method.signature, exceptions);
        method.name = COPIED + method.name;
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        wrapper.instructions.add(call(node, "start", "(" + file + ")" + file));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ASTORE, 2));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 2));
        wrapper.instructions.add(call(node, method.name, method.desc));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 2));
        wrapper.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        wrapper.instructions.add(call(node, "finish", "(" + file + file + ")V"));
        wrapper.instructions.add(new InsnNode(Opcodes.RETURN));
        node.methods.add(wrapper);
        return true;
    }

    /** Changes which file it opens, and puts that in place once everything is written. */
    private static boolean redirect(ClassNode node, MethodNode method) {
        String calls = Calls.of(node, method);
        int opens = calls.indexOf("FileOutputStream.<init>");
        if (opens < 0) {
            return false;
        }
        String writes = closed(calls.substring(opens));
        boolean compresses = SAVES.contains(writes);
        if (!compresses && !SAVES_NUMBERS.contains(writes)) {
            throw new IllegalStateException(method.name + method.desc + " calls " + writes);
        }
        MethodInsnNode open = opens(method);
        AbstractInsnNode file = open.getPrevious();
        // Compressing closes the file.
        MethodInsnNode written = compresses
                ? next(open.getNext(), null, null)
                : next(open, "java/io/DataOutputStream", "close");
        requireStraight(method, open, written);
        int started = method.maxLocals;
        method.instructions.insertBefore(open, call(node, "start", "(" + FILE + ")" + FILE));
        method.instructions.insertBefore(open, new InsnNode(Opcodes.DUP));
        method.instructions.insertBefore(open, new VarInsnNode(Opcodes.ASTORE, started));
        method.instructions.insert(written, call(node, "finish", "(" + FILE + FILE + ")V"));
        method.instructions.insert(written, file.clone(null));
        method.instructions.insert(written, new VarInsnNode(Opcodes.ALOAD, started));
        return true;
    }

    /** Forces the new file to the disk before it replaces the old one. */
    private static boolean force(ClassNode node, MethodNode method) {
        String calls = Calls.of(node, method) + " ";
        int opens = calls.indexOf("FileOutputStream.<init>");
        boolean replaces = names(method, NEW_SETTINGS) || names(method, NEW_PLAYER);
        if (!replaces && (opens < 0 || calls.startsWith(LOCKS, opens) || calls.startsWith(NAMES, opens))) {
            return false;
        }
        if (!replaces
                || opens < 0
                || !calls.startsWith(REPLACES, opens)
                || calls.lastIndexOf("FileOutputStream.<init>") != opens) {
            throw new IllegalStateException(method.name + method.desc + " calls " + calls);
        }
        MethodInsnNode open = opens(method);
        // Compressing closes the file.
        MethodInsnNode written = next(open.getNext(), null, null);
        requireStraight(method, open, written);
        method.instructions.insert(written, call(node, "finish", "(" + FILE + FILE + ")V"));
        method.instructions.insert(written, open.getPrevious().clone(null));
        method.instructions.insert(written, open.getPrevious().clone(null));
        return true;
    }

    private static boolean names(MethodNode method, String file) {
        return Arrays.stream(method.instructions.toArray())
                .anyMatch(next -> next instanceof LdcInsnNode && file.equals(((LdcInsnNode) next).cst));
    }

    private static MethodInsnNode opens(MethodNode method) {
        return next(method.instructions.getFirst(), "java/io/FileOutputStream", "<init>");
    }

    /** Without how they close what they opened, which differs per Java compiler. */
    private static String closed(String calls) {
        return (calls + " ").replaceAll("(\\w*OutputStream\\.close|Throwable\\.addSuppressed) ", "").trim();
    }

    /**
     * Whether it could keep what is in the file, which a new one does not have, or takes no file that is
     * there already. Minecraft has its options in a constant, so this looks at the whole class.
     */
    private static boolean opensAnotherWay(ClassNode node) {
        for (MethodNode method : node.methods) {
            for (AbstractInsnNode next : method.instructions.toArray()) {
                if (next instanceof FieldInsnNode && ((FieldInsnNode) next).name.matches("APPEND|CREATE_NEW")
                        || next instanceof MethodInsnNode
                                && ((MethodInsnNode) next).owner.equals("java/io/FileOutputStream")
                                && ((MethodInsnNode) next).desc.contains("Z")) {
                    return true;
                }
            }
        }
        return false;
    }

    /** The file is in a variable that still has it when everything is written. */
    private static void requireStraight(MethodNode method, MethodInsnNode open, MethodInsnNode written) {
        AbstractInsnNode file = open.getPrevious();
        if (!open.desc.equals("(" + FILE + ")V")
                || file.getOpcode() != Opcodes.ALOAD
                || !isStraight(open, written, ((VarInsnNode) file).var)) {
            throw new IllegalStateException(method.name + method.desc + " opens another file");
        }
    }

    /**
     * Whether nothing between the two can skip the second, change which file it is, or be reached from
     * elsewhere, where the variable we add has nothing in it.
     */
    private static boolean isStraight(AbstractInsnNode from, AbstractInsnNode to, int file) {
        for (AbstractInsnNode next = from; next != to; next = next.getNext()) {
            int opcode = next.getOpcode();
            boolean leaves = next instanceof JumpInsnNode
                    || next instanceof FrameNode
                    || opcode == Opcodes.ATHROW
                    || opcode == Opcodes.RETURN;
            if (leaves || opcode == Opcodes.ASTORE && ((VarInsnNode) next).var == file) {
                return false;
            }
        }
        return true;
    }

    private static int uses(MethodNode method, int variable) {
        int uses = 0;
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof VarInsnNode && ((VarInsnNode) instruction).var == variable) {
                uses++;
            }
        }
        return uses;
    }

    /** The first such call from there on, or any call at all. */
    private static MethodInsnNode next(AbstractInsnNode from, String owner, String name) {
        for (AbstractInsnNode next = from; next != null; next = next.getNext()) {
            if (next instanceof MethodInsnNode
                    && (owner == null || ((MethodInsnNode) next).owner.equals(owner))
                    && (name == null || ((MethodInsnNode) next).name.equals(name))) {
                return (MethodInsnNode) next;
            }
        }
        throw new IllegalStateException("it never calls " + name);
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
