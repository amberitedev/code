package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

import java.io.File;
import java.io.IOException;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.Method;
import java.nio.file.FileStore;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.attribute.AclFileAttributeView;
import java.nio.file.attribute.BasicFileAttributeView;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.DosFileAttributeView;
import java.nio.file.attribute.FileAttributeView;
import java.nio.file.attribute.FileOwnerAttributeView;
import java.nio.file.attribute.FileStoreAttributeView;
import java.nio.file.attribute.UserDefinedFileAttributeView;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.ListIterator;
import java.util.Map;
import java.util.Set;
import java.util.function.BiFunction;
import java.util.function.Function;

/**
 * Only an administrator could let the sandbox list the top of a drive, the folder with all users, or another folder of an
 * administrator above the sandbox's own. Java asks all of them when it resolves a path. For exactly those it now takes the
 * name that the launcher resolved. Everything below them is resolved and checked by Java as before.
 */
public class ClosedFolderTransformation {
    /** Real paths with a `|` between them, which no name can have. The top of each drive is always closed. */
    public static final String CLOSED_FOLDERS = "modrinth.sandboxagent.closedfolders";

    private static final String LINK_SUPPORT = "sun/nio/fs/WindowsLinkSupport";
    private static final String FILE_SYSTEM = "java/io/WinNTFileSystem";
    private static final String PROVIDER = "sun/nio/fs/WindowsFileSystemProvider";
    /** What NTFS, ReFS, FAT32 and exFAT all allow. */
    private static final int LONGEST_NAME = 255;
    /** What this Java still has to be changed in. Another version could have other code there. */
    private static final Set<String> UNCHANGED = new HashSet<>(Arrays.asList("getRealPath", "getNameMax", "checkAccess", "getSpace", "getFileStore"));

    public static void register(TransformerMap transformerMap) {
        transformerMap.registerMethod(LINK_SUPPORT, "getRealPath", "(Lsun/nio/fs/WindowsPath;Z)Ljava/lang/String;",
                (it, isStatic) -> isChanged("getRealPath", isStatic && transformRealPath(it)));
        transformerMap.registerMethod(PROVIDER, "checkAccess", "(Ljava/nio/file/Path;[Ljava/nio/file/AccessMode;)V",
                (it, isStatic) -> isChanged("checkAccess", transformCheckAccess(it)));
        transformerMap.registerMethod(PROVIDER, "getFileStore", "(Ljava/nio/file/Path;)Ljava/nio/file/FileStore;",
                (it, isStatic) -> isChanged("getFileStore", !isStatic && transformFileStore(it)));
        transformerMap.registerMethod(FILE_SYSTEM, "getNameMax", "(Ljava/lang/String;)I",
                (it, isStatic) -> isChanged("getNameMax", transformNameMax(it)));
        // Java 8 has no such method, and does not ask the drive before it makes a temporary file
        if (System.getProperty("java.version").startsWith("1.")) {
            UNCHANGED.remove("getNameMax");
        }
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
        Transformation.addFrame(it);
        return true;
    }

    // Asks `DriveOf` first. Java's own code runs if that knows nothing, and throws what it always did.
    private static boolean transformFileStore(ListIterator<AbstractInsnNode> it) {
        String store = "java/nio/file/FileStore";
        LabelNode isUnknown = new LabelNode();
        Transformation.createHandlerForSystemClassloader(it, DriveOf.class, Function.class);
        it.add(new VarInsnNode(Opcodes.ALOAD, 1));
        it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/Function", "apply",
                "(Ljava/lang/Object;)Ljava/lang/Object;"));
        it.add(new TypeInsnNode(Opcodes.CHECKCAST, store));
        it.add(new InsnNode(Opcodes.DUP));
        it.add(new JumpInsnNode(Opcodes.IFNULL, isUnknown));
        it.add(new InsnNode(Opcodes.ARETURN));
        it.add(isUnknown);
        Transformation.addFrame(it, store);
        it.add(new InsnNode(Opcodes.POP));
        return true;
    }

    // Replaces a 0, which Java also returns when it could not ask, and which looks like a full disk
    private static boolean transformSpace(ListIterator<AbstractInsnNode> it) {
        boolean isChanged = false;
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
            Transformation.addFrame(it, Opcodes.LONG);
            it.next();
            isChanged = true;
        }
        return isChanged;
    }

    /**
     * Adds the part of a path that the sandbox can't look at, and returns where the rest starts. The first name in the
     * last closed folder is taken as it is too, unless it is a link or can't be looked at. Java then refuses it as before.
     */
    public static class SkipClosed implements BiFunction<String, StringBuilder, Integer> {
        private static final String[] CLOSED = System.getProperty(CLOSED_FOLDERS, "").split("\\|");

        @Override
        public Integer apply(String path, StringBuilder real) {
            String closed = path.substring(0, 2);
            for (String folder : CLOSED) {
                if (folder.length() > closed.length() && isIn(folder, path)) {
                    closed = folder;
                }
            }
            int at = 3;
            if (closed.length() > 2) {
                real.append(closed, at, closed.length());
                at = closed.length() + 1;
                if (at <= path.length()) {
                    real.append('\\');
                }
            }
            if (at >= path.length()) {
                return at;
            }
            int next = path.indexOf('\\', at);
            int end = next == -1 ? path.length() : next;
            if (!isPlain(path.substring(0, end))) {
                return at;
            }
            real.append(path, at, end);
            if (next != -1) {
                real.append('\\');
            }
            return end + 1;
        }

        private static boolean isIn(String folder, String path) {
            return path.regionMatches(true, 0, folder, 0, folder.length())
                    && (path.length() == folder.length() || path.charAt(folder.length()) == '\\');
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

    /** Java's own answer about the drive of a path, or ours when the sandbox can't look at the top of that drive. */
    public static class DriveOf implements Function<Path, FileStore> {
        @Override
        public FileStore apply(Path path) {
            try {
                Method create = Class.forName("sun.nio.fs.WindowsFileStore", true, null)
                        .getDeclaredMethod("create", Class.forName("sun.nio.fs.WindowsPath", false, null));
                create.setAccessible(true);
                return (FileStore) create.invoke(null, path);
            } catch (Throwable t) {
                Path folder = path.toAbsolutePath();
                if (!Files.exists(folder)) {
                    return null;
                }
                if (!Files.isDirectory(folder) && folder.getParent() != null) {
                    folder = folder.getParent();
                }
                return new Space().apply(folder.toFile(), Drive.TOTAL) > 0 ? new Drive(folder) : null;
            }
        }
    }

    /** A drive of which we only know how much space it has. */
    private static class Drive extends FileStore {
        private static final int TOTAL = 0;
        private static final int FREE = 1;
        private static final int USABLE = 2;

        /** Not the file that was asked about, which can be gone by the next question. */
        private final Path folder;

        Drive(Path folder) {
            this.folder = folder;
        }

        private long space(int kind) throws IOException {
            if (!Files.exists(folder)) {
                throw new NoSuchFileException(folder.toString());
            }
            return new Space().apply(folder.toFile(), kind);
        }

        @Override
        public String name() {
            return "";
        }

        /** What Windows is on, and nearly every other drive. */
        @Override
        public String type() {
            return "NTFS";
        }

        @Override
        public boolean isReadOnly() {
            return false;
        }

        @Override
        public long getTotalSpace() throws IOException {
            return space(TOTAL);
        }

        @Override
        public long getUnallocatedSpace() throws IOException {
            return space(FREE);
        }

        @Override
        public long getUsableSpace() throws IOException {
            return space(USABLE);
        }

        @Override
        public boolean supportsFileAttributeView(Class<? extends FileAttributeView> type) {
            return type == BasicFileAttributeView.class || type == DosFileAttributeView.class
                    || type == AclFileAttributeView.class || type == FileOwnerAttributeView.class
                    || type == UserDefinedFileAttributeView.class;
        }

        @Override
        public boolean supportsFileAttributeView(String name) {
            return Arrays.asList("basic", "dos", "acl", "owner", "user").contains(name);
        }

        @Override
        public <V extends FileStoreAttributeView> V getFileStoreAttributeView(Class<V> type) {
            return null;
        }

        @Override
        public Object getAttribute(String attribute) throws IOException {
            switch (attribute) {
                case "totalSpace":
                    return getTotalSpace();
                case "unallocatedSpace":
                    return getUnallocatedSpace();
                case "usableSpace":
                    return getUsableSpace();
                default:
                    throw new UnsupportedOperationException("'" + attribute + "' not recognized");
            }
        }

        @Override
        public boolean equals(Object other) {
            return other instanceof Drive && folder.getRoot().equals(((Drive) other).folder.getRoot());
        }

        @Override
        public int hashCode() {
            return folder.getRoot().hashCode();
        }

        @Override
        public String toString() {
            return "(" + folder.getRoot() + ")";
        }
    }
}
