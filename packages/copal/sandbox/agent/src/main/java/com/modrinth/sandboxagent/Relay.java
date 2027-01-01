package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.BindException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.util.Arrays;
import java.util.concurrent.Semaphore;

/**
 * Windows lets nothing in a sandbox connect to a program outside of it on the same computer. So this
 * listens inside of the sandbox at an address for each program that it may reach, and passes every
 * connection on over a pipe. {@code relay.rs} is the other end.
 */
final class Relay {
    static final String PIPE = "modrinth.sandboxagent.relay.pipe";
    private static final String TOKEN = "modrinth.sandboxagent.relay.token";
    private static final String ADDRESSES = "modrinth.sandboxagent.relay.addresses";

    /** Longer than another program can hold a pipe before the launcher takes it back. */
    private static final int ATTEMPTS = 100;

    /** As many as the launcher takes. Another sandbox can connect too, and make a thread for each. */
    private final Semaphore connections = new Semaphore(16);
    private final LauncherPipes pipes =
            new LauncherPipes(System.getProperty(PIPE), System.getProperty(TOKEN));

    /** Listens when it returns. */
    static void start() throws IOException {
        Relay relay = new Relay();
        for (String address : System.getProperty(ADDRESSES).split(",")) {
            String[] parts = address.split(":");
            try {
                ServerSocket listener = new ServerSocket(Integer.parseInt(parts[1]), 0, InetAddress.getByName(parts[0]));
                thread(() -> relay.listen(listener));
            } catch (BindException e) {
                // A game that starts itself again passes these options on. Then the first one still listens.
                // Another program of this user can't be in the way while the one we pass on to listens
                System.err.println("Something listens at " + address + " already, probably the first Java of this game");
            }
        }
    }

    /** Whether that is in this sandbox, so that the game's own services never wait for the other helper. */
    static boolean listensAt(InetSocketAddress address) {
        String at = address.getAddress().getHostAddress() + ":" + address.getPort();
        return Arrays.asList(System.getProperty(ADDRESSES, "").split(",")).contains(at);
    }

    private void listen(ServerSocket listener) {
        while (true) {
            connections.acquireUninterruptibly();
            try {
                Socket socket = listener.accept();
                thread(() -> connect(socket));
            } catch (IOException e) {
                connections.release();
                e.printStackTrace();
                try {
                    // Such errors are usually temporary
                    Thread.sleep(50);
                } catch (InterruptedException stop) {
                    return;
                }
            }
        }
    }

    private void connect(Socket socket) {
        try (Socket program = socket; Pipe pipe = pipes.open(ATTEMPTS)) {
            int port = program.getLocalPort();
            pipe.out.write(new byte[] {(byte) (port >> 8), (byte) port});
            passOn(program, pipe);
        } catch (IOException | GeneralSecurityException e) {
            System.err.println("The sandbox could not pass on a connection: " + e);
        } finally {
            connections.release();
        }
    }

    /** Until the other end closes the pipe. */
    static void passOn(Socket program, Pipe pipe) throws IOException {
        program.setTcpNoDelay(true);
        thread(() -> {
            try (OutputStream out = pipe.out) {
                copy(program.getInputStream(), out);
            } catch (IOException ignored) {
                // One of both is gone, which ends the other direction too
            }
        });
        copy(pipe.in, program.getOutputStream());
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] chunk = new byte[8192];
        int read;
        while ((read = in.read(chunk)) != -1) {
            out.write(chunk, 0, read);
        }
    }

    static void thread(Runnable run) {
        Thread thread = new Thread(run, "Sandbox relay");
        thread.setDaemon(true);
        thread.start();
    }
}
