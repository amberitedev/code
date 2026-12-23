package mcrun.agent;

/** Keeps Minecraft from writing its world while a program copies it, and never for too long. */
final class Saving {
    private static Thread resuming;
    private static int pauses;
    private static volatile String misfit;

    private Saving() {}

    static void misfit(String reason) {
        misfit = reason;
        System.err.println("[mcrun] Saving cannot be paused in this Minecraft version: " + reason);
    }

    /**
     * Returns once everything is on disk, with which pause this is. Saving goes on by itself this many
     * milliseconds later.
     */
    static synchronized String pause(long millis) throws Throwable {
        if (resuming != null) {
            throw new IllegalStateException("Saving is paused already");
        }
        if (misfit != null) {
            throw new IllegalStateException("Saving cannot be paused in this Minecraft version: " + misfit);
        }
        System.setProperty(SavingTransformer.PAUSED, "true");
        try {
            Minecraft.run("save-off");
            Minecraft.run("save-all flush");
            // Points of interest have a writer of their own, which that does not wait for.
            Thread.sleep(1000);
        } catch (Throwable error) {
            turnOn();
            throw error;
        }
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
        pauses++;
        return Integer.toString(pauses);
    }

    /** Ends that pause, or any when it is empty. */
    static synchronized String resume(String pause) throws Throwable {
        if (resuming == null || !pause.isEmpty() && !pause.equals(Integer.toString(pauses))) {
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
        return Minecraft.run("save-on");
    }
}
