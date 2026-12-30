package copal.run.agent;

/** Keeps Minecraft from writing its world while a program copies it, and never for too long. */
final class Saving {
    /** How long writing the world may take where nothing else tells that it hangs. */
    private static final long WRITES_MILLIS = 100_000;
    /** A server that runs answers in its next tick. */
    private static final long ANSWERS_MILLIS = 5_000;

    /** Only before 1.8. */
    private static OldConsole console;
    private static Thread resuming;
    /** Whose pause it is, as they named themselves. */
    private static String owner = "";
    private static volatile String misfit;

    private Saving() {}

    static void misfit(String reason) {
        misfit = reason;
        System.err.println("[copal-run] Saving cannot be paused in this Minecraft version: " + reason);
    }

    static synchronized void useConsole(Object server) {
        if (!SavingTransformer.lastSaveWorks) {
            misfit("stopping would save nothing during a pause");
            return;
        }
        try {
            console = new OldConsole(server);
        } catch (NoSuchMethodException error) {
            misfit(error.getMessage());
        }
    }

    /**
     * Returns once everything is on disk. Saving goes on by itself this many milliseconds later.
     */
    static synchronized String pause(long millis, String name) throws Throwable {
        if (resuming != null) {
            throw new IllegalStateException("Saving is paused already");
        }
        if (misfit != null) {
            throw new IllegalStateException("Saving cannot be paused in this Minecraft version: " + misfit);
        }
        System.setProperty(SavingTransformer.PAUSED, "true");
        try {
            if (console != null) {
                console.type("save-off");
            } else {
                Minecraft.run("save-off");
            }
            if (ChunkWriter.exists()) {
                // `flush` writes beside the chunk writer, so an older chunk could come last. Nothing
                // older waits after this.
                saveAll("save-all");
                ChunkWriter.finish(WRITES_MILLIS);
            }
            saveAll(ChunkWriter.flushHangs() ? "save-all" : "save-all flush");
            // Not every `flush` waits: Spigot 1.7 has its own `save-all`, which knows none.
            if (ChunkWriter.exists()) {
                ChunkWriter.finish(WRITES_MILLIS);
            }
            // Points of interest have a writer of their own, which that does not wait for.
            Thread.sleep(1000);
        } catch (Throwable error) {
            try {
                turnOn();
            } catch (Throwable another) {
                error.addSuppressed(another);
            }
            throw error;
        }
        resuming = Remote.thread("copal-run saving", () -> {
            try {
                Thread.sleep(millis);
                System.err.println("[copal-run] Nobody resumed saving, so it is back on now");
                resume(Thread.currentThread());
            } catch (InterruptedException resumed) {
                // In time.
            } catch (Throwable error) {
                System.err.println("[copal-run] Could not turn saving back on: " + error);
            }
        });
        owner = name;
        Events.savingIs(true);
        return "";
    }

    private static void saveAll(String line) throws Throwable {
        if (console != null) {
            console.type(line, WRITES_MILLIS, "Saved the world", "Save complete.");
        } else {
            Minecraft.run(line);
        }
    }

    /** Ends the pause of {@code name}, or anybody's when that is empty. */
    static synchronized String resume(String name) throws Throwable {
        if (resuming == null || !name.isEmpty() && !name.equals(owner)) {
            throw new IllegalStateException("Saving was not paused, or not anymore");
        }
        return resume(resuming);
    }

    private static synchronized String resume(Thread pause) throws Throwable {
        if (resuming != pause) {
            return "";
        }
        resuming = null;
        if (pause != Thread.currentThread()) {
            pause.interrupt();
        }
        return turnOn();
    }

    private static String turnOn() throws Throwable {
        System.clearProperty(SavingTransformer.PAUSED);
        try {
            if (console == null) {
                return Minecraft.run("save-on");
            }
            // Without this answer it may be stopping, and have saved in the middle of the copy.
            console.type("save-on", ANSWERS_MILLIS, "Turned on world auto-saving", "Enabled level saving..");
            return "";
        } finally {
            Events.savingIs(false);
        }
    }
}
