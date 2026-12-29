package copal.run.agent;

import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.Properties;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * An RCON server that is up before Minecraft is. Any RCON client can log in and run commands. Types
 * 100 and up are ours; {@code src/remote.rs} is the other end.
 */
final class Remote {
    private static final int ANSWER = 0;
    private static final int COMMAND = 2;
    private static final int LOGIN = 3;
    private static final int STATE = 100;
    private static final int STOP = 101;
    private static final int FAILED = 102;
    private static final int STATS = 103;
    private static final int PAUSE_SAVING = 104;
    private static final int RESUME_SAVING = 105;
    private static final int STACK_TRACE = 106;

    /** What RCON clients expect at most in one answer packet. */
    private static final int ANSWER_BYTES = 4096;

    private static final int LOGIN_BYTES = 1024;
    private static final int COMMAND_BYTES = 1024 * 1024;

    private static final Packet DISCONNECTED = new Packet(0, 0, new byte[0]);

    private final byte[] password;
    private final long idleMillis;
    private final long forceMillis;
    private int connected;
    private long lastConnected = System.nanoTime();

    private Remote(Properties settings) {
        password = settings.getProperty("password").getBytes(StandardCharsets.UTF_8);
        idleMillis = Long.parseLong(settings.getProperty("idle-stop-millis"));
        forceMillis = Long.parseLong(settings.getProperty("force-stop-millis"));
    }

    static void start(File folder, Properties settings) throws IOException {
        Remote remote = new Remote(settings);
        ServerSocket socket = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        thread("copal-run remote", () -> remote.accept(socket));
        if (remote.idleMillis > 0) {
            thread("copal-run idle stop", remote::stopWhenIdle);
        }
        // Renamed into place, so a reader never sees half a number.
        File written = new File(folder, "port.new");
        Files.write(written.toPath(), Integer.toString(socket.getLocalPort()).getBytes(StandardCharsets.UTF_8));
        Files.move(written.toPath(), new File(folder, "port").toPath(), StandardCopyOption.ATOMIC_MOVE);
    }

    /** Daemon threads, so they never keep Java alive after Minecraft has ended. */
    static Thread thread(String name, Runnable body) {
        Thread thread = new Thread(body, name);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    private void accept(ServerSocket server) {
        boolean failed = false;
        while (true) {
            try {
                Socket socket = server.accept();
                thread("copal-run connection", () -> serve(socket));
                failed = false;
            } catch (Throwable error) {
                // Such as too many open files, which may pass.
                if (!failed) {
                    System.err.println("[copal-run] Could not accept a connection: " + error);
                }
                failed = true;
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException stop) {
                    return;
                }
            }
        }
    }

    private void serve(Socket socket) {
        // A frozen server never answers a command. On a thread of their own, answers do not keep us
        // from seeing that the other end is gone.
        BlockingQueue<Packet> requests = new LinkedBlockingQueue<>();
        thread("copal-run answers", () -> answerAll(requests, socket));
        try {
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(10_000);
            DataInputStream in = new DataInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();
            Packet login = Packet.read(in, LOGIN_BYTES);
            if (login.type != LOGIN || !MessageDigest.isEqual(login.body, password)) {
                new Packet(-1, COMMAND, new byte[0]).write(out);
                return;
            }
            new Packet(login.id, COMMAND, new byte[0]).write(out);
            socket.setSoTimeout(0);
            count(1);
            try {
                while (true) {
                    requests.add(Packet.read(in, COMMAND_BYTES));
                }
            } finally {
                count(-1);
            }
        } catch (IOException disconnected) {
            // The other end is gone, which is how every connection ends.
        } finally {
            requests.add(DISCONNECTED);
        }
    }

    /** The only one to close the connection, once every request before the end has its answer. */
    private static void answerAll(BlockingQueue<Packet> requests, Socket socket) {
        try (Socket open = socket;
                OutputStream out = open.getOutputStream()) {
            for (Packet request = requests.take(); request != DISCONNECTED; request = requests.take()) {
                answer(request, out);
            }
        } catch (IOException | InterruptedException disconnected) {
            // Nobody waits for the rest.
        }
    }

    private static void answer(Packet request, OutputStream out) throws IOException {
        switch (request.type) {
            case COMMAND:
                answerWhenReady(request, out, () -> Minecraft.run(new String(request.body, StandardCharsets.UTF_8)));
                break;
            case STATS:
                answerWhenReady(request, out, Minecraft::stats);
                break;
            case PAUSE_SAVING:
                answerWhenReady(request, out, () -> {
                    String[] pause = new String(request.body, StandardCharsets.UTF_8).split(" ", 2);
                    return Saving.pause(Long.parseLong(pause[0]), pause[1]);
                });
                break;
            case RESUME_SAVING:
                answerWhenReady(
                        request, out, () -> Saving.resume(new String(request.body, StandardCharsets.UTF_8)));
                break;
            case STACK_TRACE:
                answer(request, out, MainThread::stackTrace);
                break;
            case STATE:
                new Packet(request.id, STATE, Minecraft.state()).write(out);
                break;
            case STOP:
                try {
                    new Packet(request.id, STOP, new byte[0]).write(out);
                } finally {
                    // Also when the other end is gone already. On its own thread, because it waits
                    // while the server loads.
                    thread("copal-run stop", Remote::stop);
                }
                break;
            default:
                // Clients send a packet like this after a command to learn where its answer ends.
                new Packet(request.id, ANSWER, "Unknown request " + Integer.toHexString(request.type))
                        .write(out);
        }
    }

    private interface Question {
        String ask() throws Throwable;
    }

    private static void answerWhenReady(Packet request, OutputStream out, Question question) throws IOException {
        if (Minecraft.ready()) {
            answer(request, out, question);
        } else {
            new Packet(request.id, FAILED, "The server is not ready: " + Minecraft.state()).write(out);
        }
    }

    /** Splits the answer over as many packets as it needs. */
    private static void answer(Packet request, OutputStream out, Question question) throws IOException {
        byte[] answer;
        try {
            answer = question.ask().getBytes(StandardCharsets.UTF_8);
        } catch (Throwable error) {
            new Packet(request.id, FAILED, error.toString()).write(out);
            return;
        }
        int start = 0;
        do {
            int length = Math.min(ANSWER_BYTES, answer.length - start);
            byte[] part = new byte[length];
            System.arraycopy(answer, start, part, 0, length);
            new Packet(request.id, ANSWER, part).write(out);
            start += length;
        } while (start < answer.length);
    }

    /**
     * Java is only told to exit when there is no world to lose or no other way. Minecraft would save
     * then too, but it also stops logging, so nobody could tell.
     */
    private static void stop() {
        End.asked = true;
        try {
            while (Minecraft.loading()) {
                Thread.sleep(100);
            }
            if (Minecraft.ready()) {
                Minecraft.run("stop");
                return;
            }
        } catch (Throwable error) {
            // Asked twice. Exiting now would get in the way of the last save.
            if (Minecraft.stopping()) {
                return;
            }
            System.err.println("[copal-run] The stop command failed, exiting instead: " + error);
        }
        System.exit(0);
    }

    private synchronized void count(int change) {
        connected += change;
        lastConnected = System.nanoTime();
        notifyAll();
    }

    /** Nobody may know this server still runs, so it does not wait forever to be found. */
    private void stopWhenIdle() {
        try {
            synchronized (this) {
                while (true) {
                    long left = idleMillis - (System.nanoTime() - lastConnected) / 1_000_000;
                    if (connected > 0) {
                        wait();
                    } else if (left > 0) {
                        wait(left);
                    } else {
                        break;
                    }
                }
            }
            System.err.println("[copal-run] Nobody has been connected for " + idleMillis / 1000 + " s, stopping");
            // On its own thread, because a frozen server never answers the stop command.
            thread("copal-run stop", Remote::stop);
            Thread.sleep(forceMillis);
            System.err.println("[copal-run] The server did not stop, ending it");
            Runtime.getRuntime().halt(1);
        } catch (InterruptedException impossible) {
            Thread.currentThread().interrupt();
        }
    }

    /** Little-endian length, id and type, then the text and two zero bytes. */
    private static final class Packet {
        final int id;
        final int type;
        final byte[] body;

        Packet(int id, int type, byte[] body) {
            this.id = id;
            this.type = type;
            this.body = body;
        }

        Packet(int id, int type, String body) {
            this(id, type, body.getBytes(StandardCharsets.UTF_8));
        }

        static Packet read(DataInputStream in, int mostBytes) throws IOException {
            int length = Integer.reverseBytes(in.readInt());
            if (length < 10 || length > mostBytes + 10) {
                throw new IOException("Bad packet length " + length);
            }
            int id = Integer.reverseBytes(in.readInt());
            int type = Integer.reverseBytes(in.readInt());
            byte[] body = new byte[length - 10];
            in.readFully(body);
            in.readFully(new byte[2]);
            return new Packet(id, type, body);
        }

        void write(OutputStream out) throws IOException {
            ByteBuffer buffer = ByteBuffer.allocate(body.length + 14).order(ByteOrder.LITTLE_ENDIAN);
            buffer.putInt(body.length + 10).putInt(id).putInt(type).put(body).put((byte) 0).put((byte) 0);
            out.write(buffer.array());
            out.flush();
        }
    }
}
