package dev.amberite.mcrun.agent;

/** Keeps Minecraft from writing its world while a program copies it, and never for too long. */
final class Saving {
    private static Thread resuming;

    private Saving() {}

    /** Returns once everything is on disk. Saving goes on by itself after this many milliseconds. */
    static synchronized String pause(long millis) throws Throwable {
        if (resuming != null) {
            throw new IllegalStateException("Saving is paused already");
        }
        Minecraft.run("save-off");
        resuming = Remote.thread("mcrun saving", () -> {
            try {
                Thread.sleep(millis);
                System.err.println("[mcrun] Nobody resumed saving, so it is back on now");
                resume(Thread.currentThread());
            } catch (InterruptedException resumed) {
                // In time.
            } catch (Throwable error) {
                System.err.println("[mcrun] Could not turn saving back on: " + error);
            }
        });
        try {
            return Minecraft.run("save-all flush");
        } catch (Throwable error) {
            resume(resuming);
            throw error;
        }
    }

    static synchronized String resume() throws Throwable {
        if (resuming == null) {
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
        return Minecraft.run("save-on");
    }
}
