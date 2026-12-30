package copal.run.agent;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/**
 * Writes a file beside the old one and only then puts it in its place, so whatever happens there is
 * always a whole one. Whatever of that fails, the file still gets written as Minecraft would.
 *
 * <p>{@link SafeWriteTransformer} copies all of this into Minecraft's own classes, because some mod
 * loaders let Minecraft see none of ours. So it uses nothing but Java itself. And no channels: those
 * fail in a thread that was interrupted, where Minecraft's own writing does not.
 */
final class SafeWrite {
    private SafeWrite() {}

    /** Where to write what should end up in {@code file}. */
    static Path start(Path file) {
        try {
            if (!isReplaced(file)) {
                return file;
            }
            Path beside = file.resolveSibling(file.getFileName() + ".copal-run");
            Files.deleteIfExists(beside);
            Files.createFile(beside);
            keepPermissions(file, beside);
            return beside;
        } catch (IOException | RuntimeException noPlace) {
            return file;
        }
    }

    /** It is written and closed. */
    static void finish(Path written, Path file) throws IOException {
        boolean inPlace = written.equals(file);
        try {
            // Without this, a power cut can leave the new name with nothing in it.
            force(written.toFile());
            if (!inPlace) {
                // Another save of this file can have taken it, and then force() made an empty one.
                if (written.toFile().length() == 0) {
                    throw new IOException(written + " is gone");
                }
                Files.move(written, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException | RuntimeException refused) {
            // Such as Windows, which replaces no file that somebody reads.
            if (!inPlace) {
                overwrite(written.toFile(), file.toFile());
            }
        }
    }

    static File start(File file) {
        try {
            Path path = file.toPath();
            Path started = start(path);
            return started.equals(path) ? file : started.toFile();
        } catch (RuntimeException noPath) {
            // Windows opens "a:b", but Java has no path for it.
            return file;
        }
    }

    static void finish(File written, File file) throws IOException {
        if (!written.equals(file)) {
            finish(written.toPath(), file.toPath());
            return;
        }
        // Another save of this file can have taken it, and then force() would make an empty one.
        if (file.length() > 0) {
            tryToForce(file);
        }
    }

    /**
     * Not a link, which we would replace, and not what is on no disk. An empty file has nothing to
     * lose: Minecraft makes those itself, to put them in the place of another file.
     */
    private static boolean isReplaced(Path file) throws IOException {
        return file.getFileSystem() == FileSystems.getDefault()
                && (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)
                        || Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) && Files.size(file) > 0);
    }

    private static void keepPermissions(Path from, Path to) {
        try {
            Files.setPosixFilePermissions(to, Files.getPosixFilePermissions(from));
        } catch (IOException | RuntimeException none) {
            // It is new, or this is Windows.
        }
    }

    private static void tryToForce(File file) {
        try {
            force(file);
        } catch (IOException refused) {
            // Then it is as safe as Minecraft makes it.
        }
    }

    /** Makes the file when it is not there. */
    private static void force(File file) throws IOException {
        try (FileOutputStream written = new FileOutputStream(file, true)) {
            written.getFD().sync();
        }
    }

    /** As Minecraft would, and with as much room on the disk. */
    private static void overwrite(File written, File file) throws IOException {
        long length = written.length();
        // The old file is worth more than nothing, and Java holds no more than that at once.
        if (length == 0 || length > Integer.MAX_VALUE) {
            throw new IOException(written + " has " + length + " bytes");
        }
        byte[] saved = new byte[(int) length];
        try (DataInputStream in = new DataInputStream(new FileInputStream(written))) {
            in.readFully(saved);
        }
        // The next save tries again when somebody holds it.
        written.delete();
        try (OutputStream out = new FileOutputStream(file)) {
            out.write(saved);
        }
        tryToForce(file);
    }
}
