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

    private final byte[] token;
    private String name;

    private Relay(String name, String token) {
        this.name = name;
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
                // A game that starts itself again passes these options on. Then the first one still listens
                System.err.println("Another Java in this sandbox passes on connections to " + address);
            }
        }
    }

    private void listen(ServerSocket listener) {
        while (true) {
            try {
                Socket socket = listener.accept();
                thread(() -> connect(socket));
            } catch (IOException e) {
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
        }
    }

    /** One at a time, because each pipe tells the name of the next one. */
    private synchronized Pipe open() throws IOException, GeneralSecurityException {
        for (int attempt = 1; ; attempt++) {
            try {
                return openNext();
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

    private Pipe openNext() throws IOException, GeneralSecurityException {
        Pipe pipe = new Pipe(name);
        try {
            DataInputStream in = new DataInputStream(pipe.in);
            Proof.prove(in, pipe.out, name.getBytes(StandardCharsets.UTF_8), token);
            // Every name is as long as the first one
            byte[] next = new byte[name.length()];
            in.readFully(next);
            name = new String(next, StandardCharsets.UTF_8);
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
