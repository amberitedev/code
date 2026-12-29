package copal.run.agent;

import java.lang.reflect.Method;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executor;
import java.util.concurrent.FutureTask;

/**
 * The thread that runs the world and commands. We ask it to do nothing once a second; while it does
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

    /** Waits for its answer. */
    <T> T run(Callable<T> question) throws InterruptedException, ExecutionException {
        FutureTask<T> task = new FutureTask<>(question);
        tasks.execute(task);
        return task.get();
    }

    void ask() {
        if (waiting) {
            return;
        }
        asked = System.nanoTime();
        waiting = true;
        Thread asking = Thread.currentThread();
        try {
            tasks.execute(() -> {
                if (Thread.currentThread() != asking) {
                    thread = Thread.currentThread();
                }
                waiting = false;
            });
        } catch (RuntimeException error) {
            waiting = false;
            throw error;
        }
    }

    /** From the moment it stops, Minecraft runs a task right away on the thread that asks. */
    boolean stopping() {
        Thread asking = Thread.currentThread();
        boolean[] here = {false};
        tasks.execute(() -> here[0] = Thread.currentThread() == asking);
        return here[0];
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

    /** A game also has a server thread, for the open world. The last one loads Minecraft. */
    private static Thread byName() {
        Set<Thread> threads = Thread.getAllStackTraces().keySet();
        for (String name : new String[] {"Render thread", "Client thread", "Server thread", "main"}) {
            for (Thread thread : threads) {
                if (thread.getName().equals(name)) {
                    return thread;
                }
            }
        }
        throw new IllegalStateException("The main thread has ended");
    }
}
