package copal.run.agent;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.channels.FileChannel;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;

/**
 * Writes a file beside the old one and only then puts it in its place, so whatever happens there is
 * always a whole one. {@link SafeWriteTransformer} copies all of this into Minecraft's own classes,
 * because some mod loaders let Minecraft see none of ours. So it uses nothing but Java itself.
 */
final class SafeWrite {
    private SafeWrite() {}

    /** Where to write what should end up in {@code file}. */
    static Path start(Path file) throws IOException {
        Path beside = beside(file);
        if (!beside.equals(file)) {
            Files.deleteIfExists(beside);
        }
        return beside;
    }

    /** It is written and closed. */
    static void finish(Path file) throws IOException {
        Path beside = beside(file);
        if (beside.equals(file) || !Files.exists(beside)) {
            return;
        }
        // Without this, a power cut can leave the new name with nothing in it.
        try (FileChannel written = FileChannel.open(beside, StandardOpenOption.WRITE)) {
            written.force(true);
        }
        try {
            Files.move(beside, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException inUse) {
            // Windows replaces no file that somebody reads. Then it is written as Minecraft would.
            try (OutputStream old = Files.newOutputStream(file)) {
                Files.copy(beside, old);
            }
            Files.delete(beside);
        }
    }

    static File start(File file) throws IOException {
        return start(file.toPath()).toFile();
    }

    static void finish(File file) throws IOException {
        finish(file.toPath());
    }

    /** The file itself when it is a link, which we would replace, or not on a disk. */
    private static Path beside(Path file) {
        boolean plain = file.getFileSystem() == FileSystems.getDefault()
                && (Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)
                        || Files.notExists(file, LinkOption.NOFOLLOW_LINKS));
        return plain ? file.resolveSibling(file.getFileName() + ".copal-run") : file;
    }
}
