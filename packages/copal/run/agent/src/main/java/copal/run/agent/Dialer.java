package copal.run.agent;

import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Connects to every program that asks for it with a note in the run folder: an empty file named
 * {@code dial-<port>-<random>}, or {@code dial-pipe-<random>} for a {@link Pipe}. We connect to them
 * because our program cannot connect to one in a Windows sandbox. {@code src/dial.rs} is the other end.
 */
final class Dialer {
    private static final String NOTE = "dial-";
    private static final long LOOK_MILLIS = 200;

    /** The program behind a note may be gone, and another may have its port by now. */
    private static final int ATTEMPTS = 5;

    private static final int CONNECT_MILLIS = 2000;
    private static final int PROVE_MILLIS = 5000;

    private final File folder;
    private final byte[] token;
    private final Remote remote;

    private Dialer(File folder, byte[] token, Remote remote) {
        this.folder = folder;
        this.token = token;
        this.remote = remote;
    }

    static void start(File folder, String token, Remote remote) {
        Dialer dialer = new Dialer(folder, token.getBytes(StandardCharsets.UTF_8), remote);
        Remote.thread("copal-run dialer", dialer::look);
    }

    /** Whatever goes wrong, it looks again: without this thread nobody could reach the server. */
    private void look() {
        Set<String> seen = new HashSet<>();
        boolean failed = false;
        while (true) {
            try {
                Thread.sleep(LOOK_MILLIS);
                String[] notes = folder.list((in, name) -> name.startsWith(NOTE));
                if (notes == null) {
                    throw new IOException("cannot read " + folder);
                }
                seen.retainAll(Arrays.asList(notes));
                for (String note : notes) {
                    if (!seen.contains(note)) {
                        Remote.thread("copal-run connection", () -> answer(note));
                        seen.add(note);
                    }
                }
                failed = false;
            } catch (Throwable error) {
                failed = Remote.failed(failed, "Could not look for programs that want to connect", error);
            }
        }
    }

    private void answer(String note) {
        String[] where = note.split("-");
        for (int attempt = 0; attempt < ATTEMPTS && new File(folder, note).exists(); attempt++) {
            try {
                if (where[1].equals("pipe")) {
                    overPipe("copal-run-" + where[2]);
                } else {
                    overTcp(Integer.parseInt(where[1]));
                }
                return;
            } catch (IOException | GeneralSecurityException | RuntimeException notThem) {
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException stop) {
                    return;
                }
            }
        }
    }

    private void overTcp(int port) throws IOException, GeneralSecurityException {
        // Not through a proxy that somebody set for all of Java.
        try (Socket socket = new Socket(Proxy.NO_PROXY)) {
            InetAddress here = InetAddress.getByAddress(new byte[] {127, 0, 0, 1});
            socket.connect(new InetSocketAddress(here, port), CONNECT_MILLIS);
            socket.setTcpNoDelay(true);
            socket.setSoTimeout(PROVE_MILLIS);
            DataInputStream in = new DataInputStream(socket.getInputStream());
            OutputStream out = socket.getOutputStream();
            Proof.prove(in, out, ByteBuffer.allocate(2).putShort((short) port).array(), token);
            socket.setSoTimeout(0);
            new Connection(in, out, socket, remote, token).serve();
        }
    }

    /** A program of our own user could be behind it and say nothing. That costs one thread, until it ends. */
    private void overPipe(String name) throws IOException, GeneralSecurityException {
        try (Pipe pipe = new Pipe(name)) {
            DataInputStream in = new DataInputStream(pipe.in);
            Proof.prove(in, pipe.out, name.getBytes(StandardCharsets.UTF_8), token);
            new Connection(in, pipe.out, pipe.out, remote, token).serve();
        }
    }
}
