package copal.run.agent;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Map;
import java.util.Queue;
import java.util.TreeMap;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * One program that is connected. It asks questions, each with a number that its answer gets too, and
 * hears about every {@link Events event} without asking. {@code src/remote.rs} is the other end.
 *
 * <p>Both ways a message is a length, a number, a kind and its content.
 */
final class Connection {
    private static final int STATE = 1;
    private static final int STATS = 2;
    private static final int STACK_TRACE = 3;
    private static final int STOP = 4;
    private static final int RUN = 5;
    private static final int PAUSE_SAVING = 6;
    private static final int RESUME_SAVING = 7;
    private static final int OPEN_TCP = 8;
    private static final int OPEN_UDP = 9;

    private static final int ANSWER = 1;
    private static final int REFUSED = 2;

    /** The number and the kind. */
    private static final int HEAD_BYTES = 5;

    private static final int QUESTION_BYTES = 1024 * 1024;
    private static final int ANSWER_BYTES = 16 * 1024 * 1024;
    private static final long FLUSH_MILLIS = 1000;

    private static final Runnable END = () -> {};

    private final DataInputStream in;
    private final OutputStream out;
    private final Closeable ends;
    private final Remote remote;
    private final byte[] token;
    private final BlockingQueue<Runnable> commands = new LinkedBlockingQueue<>();

    /** Guards everything below. */
    private final Object sending = new Object();

    private final Queue<byte[]> answers = new ArrayDeque<>();
    /** Only the latest of each kind, so a program that reads slowly costs no memory. */
    private final Map<Integer, byte[]> events = new TreeMap<>();

    private boolean busy;
    private boolean ended;

    /** Closing {@code ends} ends the connection, and with it the reading. */
    Connection(DataInputStream in, OutputStream out, Closeable ends, Remote remote, byte[] token) {
        this.in = in;
        this.out = out;
        this.ends = ends;
        this.remote = remote;
        this.token = token;
    }

    /** Returns when the program is gone. */
    void serve() {
        remote.count(1);
        try {
            Remote.thread("copal-run answers", this::send);
            // Minecraft may take long for a command, or freeze. The rest is still answered.
            Remote.thread("copal-run commands", this::runCommands);
            Events.tell(this);
            while (true) {
                receive();
            }
        } catch (IOException gone) {
            // How every connection ends.
        } finally {
            Events.forget(this);
            remote.count(-1);
            end();
            // Whoever connects next may have asked for the opposite by the time these would run.
            commands.clear();
            commands.add(END);
        }
    }

    private void end() {
        synchronized (sending) {
            ended = true;
            sending.notifyAll();
        }
    }

    void tell(int kind, byte[] content) {
        synchronized (sending) {
            events.put(kind, message(0, kind, content));
            sending.notifyAll();
        }
    }

    private void receive() throws IOException {
        int length = in.readInt();
        if (length < HEAD_BYTES || length > HEAD_BYTES + QUESTION_BYTES) {
            throw new IOException("Bad length " + length);
        }
        int number = in.readInt();
        int kind = in.readByte();
        byte[] content = new byte[length - HEAD_BYTES];
        in.readFully(content);
        String text = new String(content, StandardCharsets.UTF_8);
        switch (kind) {
            case STATE:
                answer(number, Minecraft::state);
                break;
            case STATS:
                answer(number, whenReady(Minecraft::stats));
                break;
            case STACK_TRACE:
                answer(number, MainThread::stackTrace);
                break;
            case STOP:
                // First, so that whoever has the answer also sees that it stops.
                End.asked = true;
                Events.state();
                answer(number, () -> "");
                // On its own thread, because it waits while the server loads.
                Remote.thread("copal-run stop", () -> {
                    flush();
                    Remote.stop();
                });
                break;
            case RUN:
                commands.add(() -> answer(number, whenReady(() -> Minecraft.run(text))));
                break;
            case PAUSE_SAVING:
                commands.add(() -> answer(number, whenReady(() -> {
                    String[] pause = text.split(" ", 2);
                    return Saving.pause(Long.parseLong(pause[0]), pause[1]);
                })));
                break;
            case RESUME_SAVING:
                commands.add(() -> answer(number, whenReady(() -> Saving.resume(text))));
                break;
            case OPEN_TCP:
                open(number, () -> Relay.tcp(text, token));
                break;
            case OPEN_UDP:
                open(number, () -> Relay.udp(text, token));
                break;
            default:
                answer(number, () -> {
                    throw new IllegalArgumentException("Unknown question " + kind);
                });
        }
    }

    /** On its own thread. When there can be no more of those, only this player cannot come in. */
    private void open(int number, Question opens) {
        try {
            Remote.thread("copal-run player", () -> answer(number, opens));
        } catch (OutOfMemoryError tooMany) {
            answer(number, () -> {
                throw tooMany;
            });
        }
    }

    private void runCommands() {
        try {
            for (Runnable command = commands.take(); command != END; command = commands.take()) {
                command.run();
            }
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
        } finally {
            // Also when it ran out of memory, or programs would wait for commands that never run.
            end();
        }
    }

    private interface Question {
        String ask() throws Throwable;
    }

    private static final class NotReady extends Exception {
        private static final long serialVersionUID = 1;

        NotReady() {
            super("The server is not ready: " + Minecraft.state());
        }
    }

    private static Question whenReady(Question question) {
        return () -> {
            if (!Minecraft.ready()) {
                throw new NotReady();
            }
            return question.ask();
        };
    }

    private void answer(int number, Question question) {
        int kind = ANSWER;
        byte[] content;
        try {
            content = question.ask().getBytes(StandardCharsets.UTF_8);
            if (content.length > ANSWER_BYTES) {
                throw new IllegalStateException("The answer is too long");
            }
        } catch (Throwable error) {
            kind = REFUSED;
            String reason = error instanceof NotReady ? error.getMessage() : error.toString();
            content = reason.getBytes(StandardCharsets.UTF_8);
        }
        synchronized (sending) {
            answers.add(message(number, kind, content));
            sending.notifyAll();
        }
    }

    private static byte[] message(int number, int kind, byte[] content) {
        return ByteBuffer.allocate(4 + HEAD_BYTES + content.length)
                .putInt(HEAD_BYTES + content.length)
                .putInt(number)
                .put((byte) kind)
                .put(content)
                .array();
    }

    /** The only one that writes, and that closes the connection. */
    private void send() {
        try {
            try {
                for (byte[] next = next(); next != null; next = next()) {
                    out.write(next);
                }
            } finally {
                ends.close();
            }
        } catch (IOException | InterruptedException gone) {
            // Closing it ends serve() too.
        } finally {
            synchronized (sending) {
                ended = true;
                busy = false;
                sending.notifyAll();
            }
        }
    }

    private byte[] next() throws InterruptedException {
        synchronized (sending) {
            busy = false;
            sending.notifyAll();
            while (!ended && answers.isEmpty() && events.isEmpty()) {
                sending.wait();
            }
            if (ended) {
                return null;
            }
            busy = true;
            return answers.isEmpty() ? events.remove(events.keySet().iterator().next()) : answers.remove();
        }
    }

    /** Waits until everything so far is sent, as Java may be about to exit. */
    private void flush() {
        long end = System.nanoTime() + FLUSH_MILLIS * 1_000_000;
        try {
            synchronized (sending) {
                while (!ended && (busy || !answers.isEmpty() || !events.isEmpty())) {
                    long left = (end - System.nanoTime()) / 1_000_000;
                    if (left <= 0) {
                        return;
                    }
                    sending.wait(left);
                }
            }
        } catch (InterruptedException stop) {
            Thread.currentThread().interrupt();
        }
    }
}
