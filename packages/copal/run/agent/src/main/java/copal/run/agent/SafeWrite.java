package copal.run.agent;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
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
        try {
            force(file);
        } catch (IOException refused) {
            // Then it is as safe as Minecraft makes it.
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

    private static void force(File file) throws IOException {
        try (FileOutputStream written = new FileOutputStream(file, true)) {
            written.getFD().sync();
        }
    }

    private static void overwrite(File written, File file) throws IOException {
        try (InputStream in = new FileInputStream(written);
                OutputStream out = new FileOutputStream(file)) {
            byte[] buffer = new byte[8192];
            for (int length; (length = in.read(buffer)) > 0; ) {
                out.write(buffer, 0, length);
            }
        }
        try {
            force(file);
            Files.delete(written.toPath());
        } catch (IOException left) {
            // The next save removes it.
        }
    }
}
