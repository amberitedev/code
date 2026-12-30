package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

import java.io.File;
import java.io.IOException;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Paths;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.ListIterator;
import java.util.Map;
import java.util.Set;
import java.util.function.BiFunction;

/**
 * Only an administrator could let the sandbox list the top of a drive or the folder with all users, and Java asks both
 * when it resolves a path. For exactly those it now takes the name that is in the path. Everything below them is
 * resolved and checked by Java as before.
 */
public class ClosedFolderTransformation {
    /** The folder with all users. The top of each drive is always closed. */
    public static final String USERS_FOLDER = "modrinth.sandboxagent.usersfolder";

    private static final String LINK_SUPPORT = "sun/nio/fs/WindowsLinkSupport";
    private static final String FILE_SYSTEM = "java/io/WinNTFileSystem";
    private static final String PROVIDER = "sun/nio/fs/WindowsFileSystemProvider";
    /** What NTFS, ReFS, FAT32 and exFAT all allow. */
    private static final int LONGEST_NAME = 255;
    /** What this Java still has to be changed in. Another version could have other code there. */
    private static final Set<String> UNCHANGED = new HashSet<>(Arrays.asList("getRealPath", "checkAccess", "getSpace"));

    public static void register(TransformerMap transformerMap) {
        transformerMap.registerMethod(LINK_SUPPORT, "getRealPath", "(Lsun/nio/fs/WindowsPath;Z)Ljava/lang/String;",
                (it, isStatic) -> isChanged("getRealPath", isStatic && transformRealPath(it)));
        transformerMap.registerMethod(PROVIDER, "checkAccess", "(Ljava/nio/file/Path;[Ljava/nio/file/AccessMode;)V",
                (it, isStatic) -> isChanged("checkAccess", transformCheckAccess(it)));
        // Java 8 has no such method, and does not ask the drive before it makes a temporary file
        transformerMap.registerMethod(FILE_SYSTEM, "getNameMax", "(Ljava/lang/String;)I",
                (it, isStatic) -> transformNameMax(it));
        transformerMap.registerMethod(FILE_SYSTEM, "getSpace", "(Ljava/io/File;I)J",
                (it, isStatic) -> isChanged("getSpace", !isStatic && transformSpace(it)));
    }

    private static boolean isChanged(String method, boolean isChanged) {
        if (isChanged) {
            UNCHANGED.remove(method);
        }
        return isChanged;
    }

    /** Java has already loaded all of them by now. */
    public static void retransform(Instrumentation inst) {
        try {
            openToUs(inst, "sun.nio.fs");
        } catch (Throwable t) {
            System.err.println("Unable to read free disk space");
            t.printStackTrace();
        }
        for (String name : new String[] {LINK_SUPPORT, FILE_SYSTEM, PROVIDER}) {
            try {
                inst.retransformClasses(Class.forName(name.replace('/', '.'), false, null));
            } catch (Throwable t) {
                System.err.println("Unable to transform " + name);
                t.printStackTrace();
            }
        }
        if (!UNCHANGED.isEmpty()) {
            System.err.println("The sandbox does not know this Java, which may not find its files: " + UNCHANGED);
        }
    }

    // Does `inst.redefineModule(base, Set.of(), Map.of(), Map.of(name, Set.of(ours)), Set.of(), Map.of())`, which Java 8
    // does not have or need
    private static void openToUs(Instrumentation inst, String name) throws ReflectiveOperationException {
        Method getModule;
        try {
            getModule = Class.class.getMethod("getModule");
        } catch (NoSuchMethodException java8) {
            return;
        }
        Class<?> module = getModule.getReturnType();
        Object ours = getModule.invoke(ClosedFolderTransformation.class);
        Instrumentation.class
                .getMethod("redefineModule", module, Set.class, Map.class, Map.class, Set.class, Map.class)
                .invoke(inst, getModule.invoke(Object.class), Collections.emptySet(), Collections.emptyMap(),
                        Collections.singletonMap(name, Collections.singleton(ours)), Collections.emptySet(),
                        Collections.emptyMap());
    }

    // Looks for `sb.append(":\\"); start = 3;` and moves the start past the closed folders. Any other shape is left alone.
    private static boolean transformRealPath(ListIterator<AbstractInsnNode> it) {
        int path = -1;
        while (it.hasNext()) {
            AbstractInsnNode at = it.next();
            if (path < 0 && at.getOpcode() == Opcodes.INVOKEVIRTUAL && ((MethodInsnNode) at).name.equals("charAt")) {
                AbstractInsnNode variable = at.getPrevious().getPrevious();
                if (at.getPrevious().getOpcode() != Opcodes.ICONST_0 || variable.getOpcode() != Opcodes.ALOAD) {
                    return false;
                }
                path = ((VarInsnNode) variable).var;
            }
            if (at.getOpcode() != Opcodes.LDC || !":\\".equals(((LdcInsnNode) at).cst)) {
                continue;
            }
            AbstractInsnNode builder = at.getPrevious();
            AbstractInsnNode append = code(at);
            AbstractInsnNode pop = code(append);
            AbstractInsnNode three = code(pop);
            AbstractInsnNode start = code(three);
            if (path < 0 || start == null || builder.getOpcode() != Opcodes.ALOAD
                    || append.getOpcode() != Opcodes.INVOKEVIRTUAL || pop.getOpcode() != Opcodes.POP
                    || three.getOpcode() != Opcodes.ICONST_3 || start.getOpcode() != Opcodes.ISTORE) {
                return false;
            }
            while (it.next() != start) {}

            Transformation.createHandlerForSystemClassloader(it, SkipClosed.class, BiFunction.class);
            it.add(new VarInsnNode(Opcodes.ALOAD, path));
            it.add(new VarInsnNode(Opcodes.ALOAD, ((VarInsnNode) builder).var));
            it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/BiFunction", "apply",
                    "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"));
            it.add(new TypeInsnNode(Opcodes.CHECKCAST, "java/lang/Integer"));
            it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/Integer", "intValue", "()I"));
            it.add(new VarInsnNode(Opcodes.ISTORE, ((VarInsnNode) start).var));
            return true;
        }
        return false;
    }

    private static AbstractInsnNode code(AbstractInsnNode node) {
        do {
            node = node == null ? null : node.getNext();
        } while (node != null && node.getOpcode() < 0);
        return node;
    }

    // Java asks the top of the drive whether all of it is read-only, and takes no answer for a yes. Every zip would then
    // be opened read-only. The permissions of the file itself are checked before this.
    private static boolean transformCheckAccess(ListIterator<AbstractInsnNode> it) {
        while (it.hasNext()) {
            AbstractInsnNode at = it.next();
            if (at.getOpcode() != Opcodes.INVOKESTATIC || !((MethodInsnNode) at).owner.equals("sun/nio/fs/WindowsFileStore")) {
                continue;
            }
            AbstractInsnNode ask = at.getNext();
            if (ask.getOpcode() != Opcodes.INVOKEVIRTUAL || !((MethodInsnNode) ask).name.equals("isReadOnly")) {
                return false;
            }
            it.set(new InsnNode(Opcodes.POP));
            it.next();
            it.set(new InsnNode(Opcodes.ICONST_0));
            return true;
        }
        return false;
    }

    private static boolean transformNameMax(ListIterator<AbstractInsnNode> it) {
        it.add(new IntInsnNode(Opcodes.SIPUSH, LONGEST_NAME));
        it.add(new InsnNode(Opcodes.IRETURN));
        return true;
    }

    // Replaces a 0, which Java also returns when it could not ask, and which looks like a full disk
    private static boolean transformSpace(ListIterator<AbstractInsnNode> it) {
        while (it.hasNext()) {
            if (it.next().getOpcode() != Opcodes.LRETURN) {
                continue;
            }
            it.previous();
            LabelNode isKnown = new LabelNode();
            it.add(new InsnNode(Opcodes.DUP2));
            it.add(new InsnNode(Opcodes.LCONST_0));
            it.add(new InsnNode(Opcodes.LCMP));
            it.add(new JumpInsnNode(Opcodes.IFNE, isKnown));
            it.add(new InsnNode(Opcodes.POP2));
            Transformation.createHandlerForSystemClassloader(it, Space.class, BiFunction.class);
            it.add(new VarInsnNode(Opcodes.ALOAD, 1));
            it.add(new VarInsnNode(Opcodes.ILOAD, 2));
            it.add(new MethodInsnNode(Opcodes.INVOKESTATIC, "java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;"));
            it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/BiFunction", "apply",
                    "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"));
            it.add(new TypeInsnNode(Opcodes.CHECKCAST, "java/lang/Long"));
            it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/Long", "longValue", "()J"));
            it.add(isKnown);
            it.next();
        }
        return true;
    }

    /** `C:` for the top of a drive. */
    private static boolean isClosed(String folder) {
        return folder.length() == 2 || folder.equalsIgnoreCase(System.getProperty(USERS_FOLDER));
    }

    /**
     * Adds the parts of a path that are directly in a closed folder, and returns where the rest starts. Stops at a link
     * or at something it can not look at, so that Java refuses it as before.
     */
    public static class SkipClosed implements BiFunction<String, StringBuilder, Integer> {
        @Override
        public Integer apply(String path, StringBuilder real) {
            int at = 3;
            String folder = path.substring(0, 2);
            while (at < path.length() && isClosed(folder)) {
                int next = path.indexOf('\\', at);
                int end = next == -1 ? path.length() : next;
                String name = path.substring(at, end);
                String entry = folder + "\\" + name;
                // The launcher looked at the folder with all users itself
                if (!isClosed(entry) && !isPlain(entry)) {
                    break;
                }
                real.append(name);
                if (next != -1) {
                    real.append('\\');
                }
                folder = entry;
                at = end + 1;
            }
            return at;
        }

        private static boolean isPlain(String entry) {
            try {
                BasicFileAttributes attributes =
                        Files.readAttributes(Paths.get(entry), BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
                return !attributes.isSymbolicLink() && !attributes.isOther();
            } catch (IOException | RuntimeException e) {
                return false;
            }
        }
    }

    /** Asks about the folder itself instead of the top of its drive. */
    public static class Space implements BiFunction<File, Integer, Long> {
        /** The numbers `File` passes for the total, free and usable space. */
        private static final String[] KINDS = {"totalNumberOfBytes", "totalNumberOfFreeBytes", "freeBytesAvailable"};

        @Override
        public Long apply(File file, Integer kind) {
            if (!file.exists()) {
                return 0L;
            }
            try {
                File folder = file.isDirectory() ? file : file.getAbsoluteFile().getParentFile();
                Method ask = Class.forName("sun.nio.fs.WindowsNativeDispatcher", true, null)
                        .getDeclaredMethod("GetDiskFreeSpaceEx", String.class);
                ask.setAccessible(true);
                Object space = ask.invoke(null, folder.getAbsolutePath());
                Method get = space.getClass().getDeclaredMethod(KINDS[kind]);
                get.setAccessible(true);
                return (Long) get.invoke(space);
            } catch (Throwable t) {
                return 0L;
            }
        }
    }
}
