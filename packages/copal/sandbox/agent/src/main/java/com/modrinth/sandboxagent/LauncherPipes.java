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

    private final byte[] token;
    /** Another run of the launcher listens here again, as it does not know which one is next. */
    private final String first;
    private String next;

    LauncherPipes(String first, String token) {
        this.first = first;
        this.next = first;
        this.token = token.getBytes(StandardCharsets.UTF_8);
    }

    /** One at a time, because each pipe tells the name of the next one. */
    synchronized Pipe open(int attempts) throws IOException, GeneralSecurityException {
        for (int attempt = 1; ; attempt++) {
            try {
                return open(attempt % 2 == 1 ? next : first);
            } catch (IOException e) {
                // Another program can have opened it first. Then the launcher makes it again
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
}
