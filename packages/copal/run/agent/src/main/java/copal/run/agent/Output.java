package copal.run.agent;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PrintStream;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/**
 * Starts the output over when it gets too big, and keeps the part before that. This works because
 * the file is open for appending: Java goes on at its end, wherever that is now. {@code
 * src/output.rs} reads both.
 */
final class Output {
    /** Held while something is printed, and while the file starts over. */
    private static final Object PRINTING = new Object();

    private static volatile Listener listener;

    private Output() {}

    static File file(File folder) {
        return new File(folder, "output.log");
    }

    /** Listens for the first line that this fits whole. Only the last listener still hears anything. */
    static Listener listen(Pattern line) {
        synchronized (PRINTING) {
            return listener = new Listener(line);
        }
    }

    static final class Listener {
        private static final Pattern COLOR = Pattern.compile("\u001b\\[[0-9;]*m");

        private final Pattern wanted;
        private final CountDownLatch done = new CountDownLatch(1);
        private volatile String heard;

        private Listener(Pattern wanted) {
            this.wanted = wanted;
        }

        /** Whether the line is printed within this time. */
        boolean hears(long millis) throws InterruptedException {
            return done.await(millis, TimeUnit.MILLISECONDS);
        }

        private void hear(String line) {
            String text = COLOR.matcher(line).replaceAll("").trim();
            if (wanted.matcher(text).matches()) {
                heard = text;
                listener = null;
                done.countDown();
            }
        }

        /** Null until then. */
        String heard() {
            return heard;
        }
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
        /** Longer lines are not listened to. */
        private static final int LONGEST = 1000;

        private final PrintStream to;
        /** What is printed of a line so far. Errors have their own, so they never cut one in two. */
        private final ByteArrayOutputStream line = new ByteArrayOutputStream();

        Waiting(PrintStream to) {
            this.to = to;
        }

        private void tellListener(byte[] bytes, int start, int length) {
            for (int at = start; at < start + length; at++) {
                Listener listens = listener;
                if (listens == null) {
                    line.reset();
                    return;
                }
                if (bytes[at] != '\n') {
                    if (line.size() <= LONGEST) {
                        line.write(bytes[at]);
                    }
                    continue;
                }
                listens.hear(new String(line.toByteArray(), StandardCharsets.UTF_8));
                line.reset();
            }
        }

        @Override
        public void write(int piece) {
            synchronized (PRINTING) {
                to.write(piece);
                to.flush();
                tellListener(new byte[] {(byte) piece}, 0, 1);
            }
        }

        @Override
        public void write(byte[] bytes, int start, int length) {
            synchronized (PRINTING) {
                to.write(bytes, start, length);
                to.flush();
                tellListener(bytes, start, length);
            }
        }
    }
}
