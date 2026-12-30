package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import java.util.ArrayList;
import java.util.List;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.FieldInsnNode;
import org.objectweb.asm.tree.FrameNode;
import org.objectweb.asm.tree.InsnList;
import org.objectweb.asm.tree.InsnNode;
import org.objectweb.asm.tree.JumpInsnNode;
import org.objectweb.asm.tree.LabelNode;
import org.objectweb.asm.tree.LdcInsnNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;
import org.objectweb.asm.tree.VarInsnNode;

/**
 * {@code save-off} keeps Minecraft from writing blocks only. Every tick it still writes the entities
 * of chunks nobody is near (1.17+) and changed points of interest, such as beds (1.14+). Makes both
 * wait while {@link #PAUSED} is set. They stay in memory and are written on a later tick.
 *
 * <p>Before 1.9 {@code save-off} also keeps a server that stops from saving. Has it save anyway. And
 * Bukkit saves worlds even then: up to 1.13 every few minutes, and when a plugin asks for it. Keeps it
 * from that while {@link #BUKKIT_WAITS} is set. No plugin can unload a chunk, which writes it, or a
 * world, which would lose it.
 */
final class SavingTransformer implements ClassFileTransformer {
    /** A system property, because some mod loaders let Minecraft see none of our classes. */
    static final String PAUSED = "copal.run.savingPaused";
    /** Not {@link #PAUSED}, as {@code save-all} of Bukkit before 1.8 is such a save too. */
    static final String BUKKIT_WAITS = "copal.run.bukkitWaits";

    private static final byte[] KEEPS_ENTITIES = "UUID of added entity already exists".getBytes(StandardCharsets.UTF_8);
    private static final String UNLOADS_CHUNKS = "chunk_unload";
    private static final byte[] UNLOADS_CHUNKS_BYTES = UNLOADS_CHUNKS.getBytes(StandardCharsets.UTF_8);

    private static final byte[] ASKS_WHETHER_TO_SAVE = "ServerChunkCache: ".getBytes(StandardCharsets.UTF_8);

    /**
     * Whether this is a version up to 1.13, and saves when it stops while {@code save-off} is on. Newer
     * ones do by themselves.
     */
    static volatile boolean lastSaveWorks;

    @Override
    public byte[] transform(
            ClassLoader loader, String name, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (loader == null) {
            return null;
        }
        boolean entities = ServerTransformer.contains(bytes, KEEPS_ENTITIES);
        boolean asks = ServerTransformer.contains(bytes, ASKS_WHETHER_TO_SAVE);
        boolean bukkit = name != null && name.startsWith("org/bukkit/craftbukkit/")
                && (name.endsWith("/CraftWorld") || name.endsWith("/CraftServer"));
        if (!entities && !asks && !bukkit && !ServerTransformer.contains(bytes, UNLOADS_CHUNKS_BYTES)) {
            return null;
        }
        try {
            byte[] hooked = hook(bytes, asks, bukkit);
            if (hooked == null && entities) {
                Saving.misfit("nothing in " + name + " writes entities");
            }
            if (hooked == null && bukkit) {
                Saving.misfit("nothing in " + name + " saves or unloads a world");
            }
            return hooked;
        } catch (Throwable error) {
            Saving.misfit("could not change " + name + ": " + error);
            return null;
        }
    }

    private static byte[] hook(byte[] bytes, boolean asks, boolean bukkit) {
        ClassReader reader = new ClassReader(bytes);
        ClassNode node = new ClassNode();
        reader.accept(node, 0);
        boolean changed = false;
        for (MethodNode method : node.methods) {
            if (bukkit && method.name.equals("save") && method.desc.endsWith(")V")) {
                method.instructions.insert(returnWhile(BUKKIT_WAITS, new InsnList()));
                changed = true;
            } else if (bukkit && unloads(method)) {
                method.instructions.insert(returnWhile(PAUSED, new InsnList(), Opcodes.ICONST_0, Opcodes.IRETURN));
                changed = true;
            } else if (unloadsEntities(method)) {
                method.instructions.insert(returnWhile(PAUSED, new InsnList()));
                changed = true;
            } else if (ticksChunks(method)) {
                method.instructions.insert(returnWhile(PAUSED, savingIsOff(node, method)));
                changed = true;
            } else if (asks && saysWhetherToSave(node, method)) {
                alsoWhenItStops(method);
                lastSaveWorks = true;
                changed = true;
            }
        }
        if (!changed) {
            return null;
        }
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        return writer.toByteArray();
    }

    private static boolean unloads(MethodNode method) {
        return method.name.equals("unloadChunk") && method.desc.startsWith("(II") && method.desc.endsWith(")Z")
                || method.name.equals("unloadWorld") && method.desc.equals("(Lorg/bukkit/World;Z)Z");
    }

    /** Only {@code return !this.world.savingIsOff}. */
    private static boolean saysWhetherToSave(ClassNode node, MethodNode method) {
        List<AbstractInsnNode> code = new ArrayList<>();
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction.getOpcode() >= 0) {
                code.add(instruction);
            }
        }
        if (!method.desc.equals("()Z")
                || code.size() != 8
                || code.get(0).getOpcode() != Opcodes.ALOAD
                || code.get(1).getOpcode() != Opcodes.GETFIELD
                || code.get(2).getOpcode() != Opcodes.GETFIELD
                || code.get(7).getOpcode() != Opcodes.IRETURN) {
            return false;
        }
        FieldInsnNode world = (FieldInsnNode) code.get(1);
        FieldInsnNode off = (FieldInsnNode) code.get(2);
        boolean falseWhenOff = code.get(3).getOpcode() == Opcodes.IFNE
                ? code.get(4).getOpcode() == Opcodes.ICONST_1 && code.get(6).getOpcode() == Opcodes.ICONST_0
                : code.get(3).getOpcode() == Opcodes.IFEQ
                        && code.get(4).getOpcode() == Opcodes.ICONST_0
                        && code.get(6).getOpcode() == Opcodes.ICONST_1;
        return falseWhenOff
                && code.get(5).getOpcode() == Opcodes.GOTO
                && world.owner.equals(node.name)
                && world.desc.equals("L" + off.owner + ";")
                && off.desc.equals("Z");
    }

    private static void alsoWhenItStops(MethodNode method) {
        AbstractInsnNode end = method.instructions.getLast();
        while (end.getOpcode() != Opcodes.IRETURN) {
            end = end.getPrevious();
        }
        method.instructions.insertBefore(end, isSet(ServerTransformer.STOPPING));
        method.instructions.insertBefore(end, new InsnNode(Opcodes.IOR));
    }

    /** Saving everything goes over a set of chunks in the same way, but until that set is empty. */
    private static boolean unloadsEntities(MethodNode method) {
        return method.desc.equals("()V") && !method.name.startsWith("<") && callsSet(method, "removeIf") && !callsSet(method, "isEmpty");
    }

    private static boolean callsSet(MethodNode method, String name) {
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof MethodInsnNode
                    && ((MethodInsnNode) instruction).owner.equals("it/unimi/dsi/fastutil/longs/LongSet")
                    && ((MethodInsnNode) instruction).name.equals(name)) {
                return true;
            }
        }
        return false;
    }

    /** It writes points of interest and then unloads chunks, which {@code save-off} stops already. */
    private static boolean ticksChunks(MethodNode method) {
        if (!method.desc.equals("(Ljava/util/function/BooleanSupplier;)V")) {
            return false;
        }
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof LdcInsnNode && UNLOADS_CHUNKS.equals(((LdcInsnNode) instruction).cst)) {
                return true;
            }
        }
        return false;
    }

    /**
     * How the method itself asks whether {@code save-off} was used. Minecraft turns saving on again
     * before it stops, and then waits until this method has written everything. A mod may have added
     * other questions to the method, so this only takes {@code if (!this.world.savingIsOff())}.
     */
    private static InsnList savingIsOff(ClassNode node, MethodNode method) {
        for (AbstractInsnNode world : method.instructions.toArray()) {
            AbstractInsnNode self = world.getPrevious();
            AbstractInsnNode ask = world.getNext();
            if (world.getOpcode() == Opcodes.GETFIELD
                    && ((FieldInsnNode) world).owner.equals(node.name)
                    && self.getOpcode() == Opcodes.ALOAD
                    && ((VarInsnNode) self).var == 0
                    && ask.getOpcode() == Opcodes.INVOKEVIRTUAL
                    && ((MethodInsnNode) ask).desc.equals("()Z")
                    && ((FieldInsnNode) world).desc.equals("L" + ((MethodInsnNode) ask).owner + ";")
                    && ask.getNext().getOpcode() == Opcodes.IFNE) {
                InsnList list = new InsnList();
                list.add(new VarInsnNode(Opcodes.ALOAD, 0));
                list.add(world.clone(null));
                list.add(ask.clone(null));
                return list;
            }
        }
        throw new IllegalStateException("it does not ask whether saving is off");
    }

    private static InsnList isSet(String property) {
        InsnList list = new InsnList();
        list.add(new LdcInsnNode(property));
        list.add(new MethodInsnNode(
                Opcodes.INVOKESTATIC, "java/lang/Boolean", "getBoolean", "(Ljava/lang/String;)Z", false));
        return list;
    }

    /** {@code onlyIf} leaves true or false on the stack, or is empty. */
    private static InsnList returnWhile(String property, InsnList onlyIf) {
        return returnWhile(property, onlyIf, Opcodes.RETURN);
    }

    private static InsnList returnWhile(String property, InsnList onlyIf, int... returns) {
        LabelNode goOn = new LabelNode();
        InsnList list = isSet(property);
        list.add(new JumpInsnNode(Opcodes.IFEQ, goOn));
        if (onlyIf.size() > 0) {
            list.add(onlyIf);
            list.add(new JumpInsnNode(Opcodes.IFEQ, goOn));
        }
        for (int instruction : returns) {
            list.add(new InsnNode(instruction));
        }
        list.add(goOn);
        list.add(new FrameNode(Opcodes.F_SAME, 0, null, 0, null));
        // Two frames cannot share a place, and the method may start with one.
        list.add(new InsnNode(Opcodes.NOP));
        return list;
    }
}
