package copal.run.agent;

import java.io.Closeable;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.PortUnreachableException;
import java.net.Proxy;
import java.net.Socket;
import java.net.SocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

/**
 * Brings one player from the program to Minecraft, in a Windows sandbox where only another sandbox can connect to.
 * Minecraft sees an address that the program made up. {@code src/relay.rs} is the other end.
 */
final class Relay {
    private static final int CONNECT_MILLIS = 2000;
    private static final int COPY_BYTES = 8 * 1024;
    private static final int PACKET_BYTES = 65535;

    private Relay() {}

    /** What the program asks: the name of its pipe, the player's address, and Minecraft's address and port. */
    static String tcp(String asks, byte[] token) throws IOException {
        String[] parts = asks.split(" ");
        Socket game = new Socket(Proxy.NO_PROXY);
        try {
            game.setTcpNoDelay(true);
            game.bind(from(parts[1]));
            game.connect(to(parts), CONNECT_MILLIS);
            pass(parts[0], token, game, out -> copy(game.getInputStream(), out), in -> {
                copy(in, game.getOutputStream());
                // Minecraft still reads what the player said last, and then ends it.
                game.shutdownOutput();
            });
        } catch (IOException | RuntimeException | OutOfMemoryError error) {
            game.close();
            throw error;
        }
        return "";
    }

    /** A voice mod, for one. Every packet comes after its length. */
    static String udp(String asks, byte[] token) throws IOException {
        String[] parts = asks.split(" ");
        DatagramSocket game = new DatagramSocket(from(parts[1]));
        try {
            game.connect(to(parts));
            pass(parts[0], token, game, out -> hear(game, out), in -> say(in, game));
        } catch (IOException | RuntimeException | OutOfMemoryError error) {
            game.close();
            throw error;
        }
        return "";
    }

    private interface Way<T> {
        void pass(T stream) throws IOException;
    }

    /** One thread each way. {@code there} ends without an error when Minecraft may still answer. */
    private static void pass(
            String pipe, byte[] token, Closeable game, Way<OutputStream> back, Way<DataInputStream> there) {
        Remote.thread("copal-run player", () -> {
            boolean ended = false;
            try (Pipe program = new Pipe("copal-run-" + pipe)) {
                DataInputStream in = new DataInputStream(program.in);
                Proof.prove(in, program.out, ("copal-run-" + pipe).getBytes(StandardCharsets.UTF_8), token);
                Remote.thread("copal-run player answers", () -> {
                    try (OutputStream out = program.out) {
                        back.pass(out);
                    } catch (IOException gone) {
                        // How every connection ends.
                    } finally {
                        close(game);
                    }
                });
                there.pass(in);
                ended = true;
            } catch (IOException | GeneralSecurityException gone) {
                // The player left, or Minecraft hung up.
            } finally {
                if (!ended) {
                    close(game);
                }
            }
        });
    }

    private static void close(Closeable game) {
        try {
            game.close();
        } catch (IOException closed) {
            // Then it is.
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] bytes = new byte[COPY_BYTES];
        for (int length; (length = in.read(bytes)) >= 0; ) {
            out.write(bytes, 0, length);
        }
    }

    private static void hear(DatagramSocket game, OutputStream out) throws IOException {
        byte[] bytes = new byte[2 + PACKET_BYTES];
        while (true) {
            DatagramPacket packet = new DatagramPacket(bytes, 2, PACKET_BYTES);
            try {
                game.receive(packet);
            } catch (PortUnreachableException nobody) {
                // The mod does not listen yet.
                continue;
            }
            int length = packet.getLength();
            bytes[0] = (byte) (length >> 8);
            bytes[1] = (byte) length;
            out.write(bytes, 0, 2 + length);
        }
    }

    private static void say(DataInputStream in, DatagramSocket game) throws IOException {
        while (true) {
            byte[] bytes = new byte[in.readUnsignedShort()];
            in.readFully(bytes);
            try {
                game.send(new DatagramPacket(bytes, bytes.length));
            } catch (PortUnreachableException nobody) {
                // The mod does not listen yet.
            }
        }
    }

    private static SocketAddress from(String madeUp) throws IOException {
        return new InetSocketAddress(address(madeUp), 0);
    }

    private static SocketAddress to(String[] parts) throws IOException {
        return new InetSocketAddress(address(parts[2]), Integer.parseInt(parts[3]));
    }

    /** Asks nobody, as a name would. */
    private static InetAddress address(String numbers) throws IOException {
        return InetAddress.getByName(numbers);
    }
}
