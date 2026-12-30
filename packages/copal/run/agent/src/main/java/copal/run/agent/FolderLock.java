package copal.run.agent;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;

/**
 * Keeps a second server out of this one's folder, also when nobody can find the first one any more.
 * The system lets go of it when Java is gone, however it ended. Minecraft does the same for a world,
 * but only since 1.16. Before that the second one runs, and the first silently stops saving.
 */
final class FolderLock {
    private static final String FILE = "copal-run.lock";
    /** Far behind the end, as Windows lets nobody read what is locked, and a backup may want to. */
    private static final long PLACE = 1L << 30;
    /** Windows may take a moment to let go of that of a server that just ended. */
    private static final long WITHIN_NANOS = 10_000_000_000L;

    /**
     * Never closed, as that lets go of it. Outside Windows, so does a mod that opens and closes the
     * same file, such as one that backs up the whole folder. Then only our record is left.
     */
    private static FileChannel held;

    private FolderLock() {}

    /** Whether this is the only server here. Java starts in the folder of the server. */
    static boolean take(String start) {
        try {
            held = FileChannel.open(
                    Paths.get(FILE), StandardOpenOption.CREATE, StandardOpenOption.READ, StandardOpenOption.WRITE);
            long began = System.nanoTime();
            while (held.tryLock(PLACE, 1, false) == null) {
                // Some servers start Java once more with the same arguments, and wait for it.
                if (start.equals(holder())) {
                    return true;
                }
                if (System.nanoTime() - began > WITHIN_NANOS) {
                    return false;
                }
                Thread.sleep(100);
            }
            held.truncate(0);
            held.write(ByteBuffer.wrap(start.getBytes(StandardCharsets.UTF_8)), 0);
        } catch (IOException error) {
            // Not every network drive has locks, and we also write down what runs.
            System.err.println("[copal-run] Could not lock the folder of this server: " + error);
        } catch (InterruptedException stop) {
            return false;
        }
        return true;
    }

    private static String holder() {
        ByteBuffer start = ByteBuffer.allocate(256);
        try {
            held.read(start, 0);
        } catch (IOException error) {
            // Somebody has it, whoever that is.
            return "";
        }
        return new String(start.array(), 0, start.position(), StandardCharsets.UTF_8);
    }
}
