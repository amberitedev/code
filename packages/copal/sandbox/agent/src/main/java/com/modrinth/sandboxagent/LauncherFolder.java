package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;

import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * A folder of named pipes that only this sandbox and its launcher can open. Java 8 can't use a Unix
 * socket, but it can open these as files. It only asks: the launcher makes the files of each connection,
 * because nothing in the sandbox can change the folder.
 */
final class LauncherFolder {
    /** A launcher that was started again just now answers within this time. */
    private static final long ANSWER_NANOS = TimeUnit.SECONDS.toNanos(5);
    private static final int LOOK_MILLIS = 5;

    /** Held until this Java ends. Closing it would let go of the lock. */
    private static FileChannel first;

    private final Path folder;

    LauncherFolder(String folder) {
        this.folder = Paths.get(folder);
    }

    /** Whether no other Java of this sandbox was here before. The folder it looks in is the sandbox's own. */
    static boolean isFirstJava() throws IOException {
        Path file = Paths.get(System.getProperty("java.io.tmpdir"), "sandbox-relay.lock");
        first = FileChannel.open(file, StandardOpenOption.CREATE, StandardOpenOption.WRITE);
        return first.tryLock() != null;
    }

    Pipe open() throws IOException {
        String name = UUID.randomUUID().toString();
        Path in = folder.resolve(name + "-in");
        // Opening it only to write would wait for a launcher, for as long as there is none
        try (RandomAccessFile ask = new RandomAccessFile(folder.resolve("ask").toFile(), "rw")) {
            ask.write((name + "\n").getBytes(StandardCharsets.US_ASCII));
            waitFor(in);
        }
        FileInputStream fromLauncher = new FileInputStream(in.toFile());
        try {
            // Made before the other one
            return new Pipe(fromLauncher, new FileOutputStream(folder.resolve(name + "-out").toFile()));
        } catch (IOException | RuntimeException e) {
            fromLauncher.close();
            throw e;
        }
    }

    private static void waitFor(Path file) throws IOException {
        long start = System.nanoTime();
        while (!Files.exists(file)) {
            if (System.nanoTime() - start > ANSWER_NANOS) {
                throw new FileNotFoundException("the launcher does not answer");
            }
            try {
                Thread.sleep(LOOK_MILLIS);
            } catch (InterruptedException stop) {
                Thread.currentThread().interrupt();
                throw new IOException(stop);
            }
        }
    }
}
