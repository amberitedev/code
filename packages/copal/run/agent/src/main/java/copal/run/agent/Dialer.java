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
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Connects to every program that asks for it with a note in the run folder: an empty file named
 * {@code dial-<port>-<random>}. We connect to them because nobody can connect to a program in a
 * Windows sandbox. {@code src/dial.rs} is the other end.
 */
final class Dialer {
    private static final String NOTE = "dial-";
    private static final long LOOK_MILLIS = 200;

    /** The program behind a note may be gone, and another may have its port by now. */
    private static final int ATTEMPTS = 5;

    private static final int CONNECT_MILLIS = 2000;
    private static final int PROVE_MILLIS = 5000;
    private static final int RANDOM_BYTES = 32;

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
        int port;
        try {
            port = Integer.parseInt(note.split("-")[1]);
        } catch (RuntimeException notOurs) {
            return;
        }
        for (int attempt = 0; attempt < ATTEMPTS && new File(folder, note).exists(); attempt++) {
            // Not through a proxy that somebody set for all of Java.
            try (Socket socket = new Socket(Proxy.NO_PROXY)) {
                InetAddress here = InetAddress.getByAddress(new byte[] {127, 0, 0, 1});
                socket.connect(new InetSocketAddress(here, port), CONNECT_MILLIS);
                socket.setTcpNoDelay(true);
                socket.setSoTimeout(PROVE_MILLIS);
                DataInputStream in = new DataInputStream(socket.getInputStream());
                byte[] address = ByteBuffer.allocate(2).putShort((short) port).array();
                prove(in, socket.getOutputStream(), address, token);
                socket.setSoTimeout(0);
                new Connection(socket, in, remote).serve();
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

    /**
     * Any program could have taken the port or opened the pipe, so both sides prove that they know the
     * token, without telling it. The address is the port or the name of the pipe. It is part of the
     * proof, so that no program can sit in between and pass it on.
     */
    static void prove(DataInputStream in, OutputStream out, byte[] address, byte[] token)
            throws IOException, GeneralSecurityException {
        byte[] ours = new byte[RANDOM_BYTES];
        new SecureRandom().nextBytes(ours);
        out.write(ours);
        byte[] theirs = new byte[RANDOM_BYTES];
        in.readFully(theirs);
        byte[] proof = new byte[RANDOM_BYTES];
        in.readFully(proof);
        if (!MessageDigest.isEqual(proof, proof("program", address, token, ours, theirs))) {
            throw new IOException("This is not the program that asked");
        }
        out.write(proof("agent", address, token, ours, theirs));
    }

    private static byte[] proof(String who, byte[] address, byte[] token, byte[] ours, byte[] theirs)
            throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(token, "HmacSHA256"));
        mac.update(("copal-run 1 " + who).getBytes(StandardCharsets.UTF_8));
        mac.update(address);
        mac.update(ours);
        return mac.doFinal(theirs);
    }
}
