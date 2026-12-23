package dev.amberite.mcrun.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.FieldInsnNode;
import org.objectweb.asm.tree.FieldNode;
import org.objectweb.asm.tree.InsnList;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.InvokeDynamicInsnNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.VarInsnNode;

/**
 * Finds the method that starts a dedicated server, by the line it logs because names differ per
 * version and loader. Makes it keep the server in a new field of its own class, and say how loading
 * went in a system property: some mod loaders let Minecraft see none of our classes.
 */
final class ServerTransformer implements ClassFileTransformer {
    static final String SERVER = "mcrun$server";
    static final String STATE = "mcrun.server";
    static final String LOADING = "loading";

    private static final String LOGGED = "Starting minecraft server version ";
    private static final byte[] LOGGED_BYTES = LOGGED.getBytes(StandardCharsets.UTF_8);

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null || !contains(bytes, LOGGED_BYTES)) {
            return null;
        }
        // Java ignores an exception thrown here, which would hide a version we do not fit.
        try {
            byte[] hooked = hook(bytes);
            if (hooked != null) {
                Minecraft.serverIs(loader, name.replace('/', '.'));
            }
            return hooked;
        } catch (Throwable error) {
            Minecraft.misfit("Could not change " + name + ": " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        boolean changed = false;
        for (MethodNode method : node.methods) {
            boolean isStatic = (method.access & Opcodes.ACC_STATIC) != 0;
            if (isStatic || !method.desc.equals("()Z") || !logsStart(method)) {
                continue;
            }
            for (AbstractInsnNode instruction : method.instructions.toArray()) {
                if (instruction.getOpcode() == Opcodes.IRETURN) {
                    InsnList result = new InsnList();
                    result.add(new InsnNode(Opcodes.DUP));
                    result.add(call("java/lang/String", "valueOf", "(Z)Ljava/lang/String;"));
                    result.add(setState());
                    method.instructions.insertBefore(instruction, result);
                }
            }
            // Only here is `this` sure to be in reach: Minecraft's optimizer drops it later on.
            InsnList self = new InsnList();
            self.add(new VarInsnNode(Opcodes.ALOAD, 0));
            self.add(new FieldInsnNode(Opcodes.PUTSTATIC, node.name, SERVER, "Ljava/lang/Object;"));
            self.add(new LdcInsnNode(LOADING));
            self.add(setState());
            method.instructions.insert(self);
            changed = true;
        }
        if (!changed) {
            return null;
        }
        int access = Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC | Opcodes.ACC_VOLATILE | Opcodes.ACC_SYNTHETIC;
        node.fields.add(new FieldNode(access, SERVER, "Ljava/lang/Object;", null, null));
        // No new branches, so the stack map frames stay as they were.
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        return writer.toByteArray();
    }

    /** Puts the text on the stack, {@code loading}, {@code true} or {@code false}, in {@link #STATE}. */
    private static InsnList setState() {
        String takes = "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;";
        InsnList list = new InsnList();
        list.add(new LdcInsnNode(STATE));
        list.add(new InsnNode(Opcodes.SWAP));
        list.add(call("java/lang/System", "setProperty", takes));
        list.add(new InsnNode(Opcodes.POP));
        return list;
    }

    private static MethodInsnNode call(String owner, String method, String description) {
        return new MethodInsnNode(Opcodes.INVOKESTATIC, owner, method, description, false);
    }

    private static boolean logsStart(MethodNode method) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof LdcInsnNode && isStartLine(((LdcInsnNode) instruction).cst)) {
                return true;
            }
            if (instruction instanceof InvokeDynamicInsnNode) {
                for (Object argument : ((InvokeDynamicInsnNode) instruction).bsmArgs) {
                    if (isStartLine(argument)) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    private static boolean isStartLine(Object constant) {
        return constant instanceof String && ((String) constant).startsWith(LOGGED);
    }

    private static boolean contains(byte[] bytes, byte[] wanted) {
        outer:
        for (int start = 0; start <= bytes.length - wanted.length; start++) {
            for (int offset = 0; offset < wanted.length; offset++) {
                if (bytes[start + offset] != wanted[offset]) {
                    continue outer;
                }
            }
            return true;
        }
        return false;
    }
}
