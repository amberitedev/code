package copal.run.agent;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;

/**
 * Starts the output over when it gets too big, and keeps the part before that. This works because
 * the file is open for appending: Java goes on at its end, wherever that is now. {@code
 * src/output.rs} reads both.
 */
final class Output {
    /** Held while something is printed, and while the file starts over. */
    private static final Object PRINTING = new Object();

    private Output() {}

    static File file(File folder) {
        return new File(folder, "output.log");
    }

    static void keepSmall(File folder, long limit) throws IOException {
        System.setOut(new PrintStream(new Waiting(System.out), true, "UTF-8"));
        System.setErr(new PrintStream(new Waiting(System.err), true, "UTF-8"));
        File current = file(folder);
        File earlier = new File(folder, "output.earlier.log");
        Remote.thread("copal-run output", () -> {
            boolean failed = false;
            while (true) {
                try {
                    Thread.sleep(1000);
                    if (current.length() > limit) {
                        startOver(current, earlier);
                    }
                    failed = false;
                } catch (InterruptedException stop) {
                    return;
                } catch (IOException error) {
                    // Once, as this is printed to that same file.
                    if (!failed) {
                        System.err.println("[copal-run] Could not shorten the output: " + error);
                    }
                    failed = true;
                }
            }
        });
    }

    private static void startOver(File current, File earlier) throws IOException {
        try (InputStream in = Files.newInputStream(current.toPath());
                OutputStream out = Files.newOutputStream(earlier.toPath());
                FileChannel file = FileChannel.open(current.toPath(), StandardOpenOption.WRITE)) {
            copy(in, out);
            // A line printed after the last look at the file would be gone. Most is copied by now, so
            // Minecraft hardly waits.
            synchronized (PRINTING) {
                copy(in, out);
                file.truncate(0);
            }
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] part = new byte[64 * 1024];
        for (int length = in.read(part); length > 0; length = in.read(part)) {
            out.write(part, 0, length);
        }
    }

    private static final class Waiting extends OutputStream {
        private final PrintStream to;

        Waiting(PrintStream to) {
            this.to = to;
        }

        @Override
        public void write(int piece) {
            synchronized (PRINTING) {
                to.write(piece);
                to.flush();
            }
        }

        @Override
        public void write(byte[] bytes, int start, int length) {
            synchronized (PRINTING) {
                to.write(bytes, start, length);
                to.flush();
            }
        }
    }
}
