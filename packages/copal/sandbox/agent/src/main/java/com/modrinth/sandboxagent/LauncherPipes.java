package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;
import copal.run.agent.Proof;

import java.io.DataInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;

/** Opens pipes to a program outside of the sandbox, a new one for each connection. */
final class LauncherPipes {
    private static final int RETRY_MILLIS = 200;

    private final String name;
    private final byte[] token;

    LauncherPipes(String name, String token) {
        this.name = name;
        this.token = token.getBytes(StandardCharsets.UTF_8);
    }

    /** One at a time, because the other end listens for one at a time. */
    synchronized Pipe open(int attempts) throws IOException, GeneralSecurityException {
        for (int attempt = 1; ; attempt++) {
            try {
                return open();
            } catch (IOException e) {
                // Another program, or another Java of this game, can have been first
                if (attempt == attempts) {
                    throw e;
                }
            }
            try {
                Thread.sleep(RETRY_MILLIS);
            } catch (InterruptedException stop) {
                Thread.currentThread().interrupt();
                throw new IOException(stop);
            }
        }
    }

    private Pipe open() throws IOException, GeneralSecurityException {
        Pipe pipe = new Pipe(name);
        try {
            Proof.prove(new DataInputStream(pipe.in), pipe.out, name.getBytes(StandardCharsets.UTF_8), token);
            return pipe;
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            pipe.close();
            throw e;
        }
    }
}
