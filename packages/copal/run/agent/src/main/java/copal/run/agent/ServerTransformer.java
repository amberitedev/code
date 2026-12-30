package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import java.util.function.Predicate;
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
 * went in a system property: some mod loaders let Minecraft see none of our classes. In the same way
 * the method that saves everything for the last time says that it does.
 */
final class ServerTransformer implements ClassFileTransformer {
    static final String SERVER = "copal$server";
    static final String STATE = "copal.run.server";
    static final String LOADING = "loading";
    static final String STOPPING = "copal.run.stopping";

    private static final String LOGGED = "Starting minecraft server version ";
    private static final byte[] LOGGED_BYTES = LOGGED.getBytes(StandardCharsets.UTF_8);
    private static final String LOGGED_LAST = "Stopping server";

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        // Its name is the same everywhere, but old Paper adds a version to the package. A plugin may log
        // the same line.
        boolean maybeStops = name != null
                && name.startsWith("net/minecraft/server/")
                && name.endsWith("/MinecraftServer");
        if (loader == null || !maybeStops && !contains(bytes, LOGGED_BYTES)) {
            return null;
        }
        // Java ignores an exception thrown here, which would hide a version we do not fit.
        try {
            ClassReader reader = new ClassReader(bytes);
            ClassNode node = new ClassNode();
            reader.accept(node, 0);
            boolean starts = hookStart(node);
            boolean stops = maybeStops && hookStop(node);
            if (maybeStops && !stops) {
                System.err.println("[copal-run] Cannot see when this Minecraft version saves for the last time");
            }
            if (!starts && !stops) {
                return null;
            }
            // No new branches, so the stack map frames stay as they were.
            ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
            node.accept(writer);
            byte[] hooked = writer.toByteArray();
            if (starts) {
                Minecraft.serverIs(loader, name.replace('/', '.'));
            }
            return hooked;
        } catch (Throwable error) {
            Minecraft.misfit("Could not change " + name + ": " + error);
            return null;
        }
    }

    private static boolean hookStart(ClassNode node) {
        boolean changed = false;
        for (MethodNode method : node.methods) {
            boolean isStatic = (method.access & Opcodes.ACC_STATIC) != 0;
            if (isStatic || !method.desc.equals("()Z") || !logs(method, ServerTransformer::isStartLine)) {
                continue;
            }
            for (AbstractInsnNode instruction : method.instructions.toArray()) {
                if (instruction.getOpcode() == Opcodes.IRETURN) {
                    InsnList result = new InsnList();
                    result.add(new InsnNode(Opcodes.DUP));
                    result.add(call("java/lang/String", "valueOf", "(Z)Ljava/lang/String;"));
                    result.add(set(STATE));
                    method.instructions.insertBefore(instruction, result);
                }
            }
            // Only here is `this` sure to be in reach: Minecraft's optimizer drops it later on.
            InsnList self = new InsnList();
            self.add(new VarInsnNode(Opcodes.ALOAD, 0));
            self.add(new FieldInsnNode(Opcodes.PUTSTATIC, node.name, SERVER, "Ljava/lang/Object;"));
            self.add(new LdcInsnNode(LOADING));
            self.add(set(STATE));
            method.instructions.insert(self);
            changed = true;
        }
        if (!changed) {
            return false;
        }
        int access = Opcodes.ACC_PUBLIC | Opcodes.ACC_STATIC | Opcodes.ACC_VOLATILE | Opcodes.ACC_SYNTHETIC;
        node.fields.add(new FieldNode(access, SERVER, "Ljava/lang/Object;", null, null));
        return true;
    }

    private static boolean hookStop(ClassNode node) {
        boolean changed = false;
        for (MethodNode method : node.methods) {
            boolean isStatic = (method.access & Opcodes.ACC_STATIC) != 0;
            if (isStatic || !method.desc.equals("()V") || !logs(method, LOGGED_LAST::equals)) {
                continue;
            }
            InsnList stops = new InsnList();
            stops.add(new LdcInsnNode("true"));
            stops.add(set(STOPPING));
            method.instructions.insert(stops);
            changed = true;
        }
        return changed;
    }

    /** Puts the text on the stack in a system property. */
    private static InsnList set(String property) {
        String takes = "(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;";
        InsnList list = new InsnList();
        list.add(new LdcInsnNode(property));
        list.add(new InsnNode(Opcodes.SWAP));
        list.add(call("java/lang/System", "setProperty", takes));
        list.add(new InsnNode(Opcodes.POP));
        return list;
    }

    private static MethodInsnNode call(String owner, String method, String description) {
        return new MethodInsnNode(Opcodes.INVOKESTATIC, owner, method, description, false);
    }

    private static boolean logs(MethodNode method, Predicate<Object> line) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof LdcInsnNode && line.test(((LdcInsnNode) instruction).cst)) {
                return true;
            }
            if (instruction instanceof InvokeDynamicInsnNode) {
                for (Object argument : ((InvokeDynamicInsnNode) instruction).bsmArgs) {
                    if (line.test(argument)) {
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

    static boolean contains(byte[] bytes, byte[] wanted) {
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
