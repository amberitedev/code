package dev.amberite.mcrun.agent;

import java.lang.reflect.Method;
import java.util.concurrent.Executor;

/**
 * The thread that runs the whole world. We ask it to do nothing once a second; as long as it does
 * not get to that, the server is frozen.
 */
final class MainThread {
    private static volatile Thread thread;

    private final Executor tasks;
    private volatile long asked;
    private volatile boolean waiting;

    MainThread(Object server) throws ReflectiveOperationException {
        if (server instanceof Executor) {
            tasks = (Executor) server;
        } else {
            // Before 1.14.
            Method add = Minecraft.onlyMethod(server, null, Runnable.class);
            add.setAccessible(true);
            tasks = task -> {
                try {
                    add.invoke(server, task);
                } catch (ReflectiveOperationException error) {
                    throw new IllegalStateException(error);
                }
            };
        }
    }

    void ask() {
        if (waiting) {
            return;
        }
        asked = System.nanoTime();
        waiting = true;
        try {
            tasks.execute(() -> {
                thread = Thread.currentThread();
                waiting = false;
            });
        } catch (RuntimeException error) {
            waiting = false;
            throw error;
        }
    }

    long frozenNanos() {
        // It may have answered and be asked again in the middle of this.
        return waiting ? Math.max(0, System.nanoTime() - asked) : 0;
    }

    /** What it is doing right now, also while the server starts and we do not know the thread yet. */
    static String stackTrace() {
        Thread main = thread != null ? thread : byName();
        StringBuilder text = new StringBuilder(main.getName() + " (" + main.getState() + ")");
        for (StackTraceElement line : main.getStackTrace()) {
            text.append("\n\tat ").append(line);
        }
        return text.toString();
    }

    private static Thread byName() {
        Thread java = null;
        for (Thread thread : Thread.getAllStackTraces().keySet()) {
            if (thread.getName().equals("Server thread")) {
                return thread;
            }
            // Loads Minecraft, and has ended once that runs.
            if (thread.getName().equals("main")) {
                java = thread;
            }
        }
        if (java == null) {
            throw new IllegalStateException("The main thread has ended");
        }
        return java;
    }
}
