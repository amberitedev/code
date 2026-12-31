package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;
import copal.run.agent.Proof;

import java.io.DataInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.BindException;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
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
    private static final int RETRY_MILLIS = 200;

    /** As many as the launcher takes. Another sandbox can connect too, and make a thread for each. */
    private final Semaphore connections = new Semaphore(16);
    private final byte[] token;
    /** Another run of the launcher listens here again, as it does not know which one is next. */
    private final String first;
    private String next;

    private Relay(String first, String token) {
        this.first = first;
        this.next = first;
        this.token = token.getBytes(StandardCharsets.UTF_8);
    }

    /** Listens when it returns. */
    static void start() throws IOException {
        Relay relay = new Relay(System.getProperty(PIPE), System.getProperty(TOKEN));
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
        try (Socket program = socket; Pipe pipe = open()) {
            program.setTcpNoDelay(true);
            int port = program.getLocalPort();
            pipe.out.write(new byte[] {(byte) (port >> 8), (byte) port});
            thread(() -> {
                try (OutputStream out = pipe.out) {
                    copy(program.getInputStream(), out);
                } catch (IOException ignored) {
                    // One of both is gone, which ends the other direction too
                }
            });
            copy(pipe.in, program.getOutputStream());
        } catch (IOException | GeneralSecurityException e) {
            System.err.println("The sandbox could not pass on a connection: " + e);
        } finally {
            connections.release();
        }
    }

    /** One at a time, because each pipe tells the name of the next one. */
    private synchronized Pipe open() throws IOException, GeneralSecurityException {
        for (int attempt = 1; ; attempt++) {
            try {
                return open(attempt % 2 == 1 ? next : first);
            } catch (IOException e) {
                // Another program can have opened it first. Then the launcher makes it again
                if (attempt == ATTEMPTS) {
                    throw e;
                }
            }
            try {
                Thread.sleep(RETRY_MILLIS);
            } catch (InterruptedException stop) {
                throw new IOException(stop);
            }
        }
    }

    private Pipe open(String name) throws IOException, GeneralSecurityException {
        Pipe pipe = new Pipe(name);
        try {
            DataInputStream in = new DataInputStream(pipe.in);
            Proof.prove(in, pipe.out, name.getBytes(StandardCharsets.UTF_8), token);
            // Every name is as long as the first one
            byte[] told = new byte[first.length()];
            in.readFully(told);
            next = new String(told, StandardCharsets.UTF_8);
            return pipe;
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            pipe.close();
            throw e;
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] chunk = new byte[8192];
        int read;
        while ((read = in.read(chunk)) != -1) {
            out.write(chunk, 0, read);
        }
    }

    private static void thread(Runnable run) {
        Thread thread = new Thread(run, "Sandbox relay");
        thread.setDaemon(true);
        thread.start();
    }
}
