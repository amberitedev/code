package copal.run.agent;

import java.io.File;
import java.io.IOException;
import java.lang.reflect.Method;
import java.nio.file.Files;
import java.util.Properties;

/** How programs reach this server, and what happens when none does. */
final class Remote {
    private final long idleMillis;
    private final long forceMillis;
    /** Minecraft took the stop command, so it ends by itself. */
    private static volatile boolean stops;

    private int connected;
    private long lastConnected = System.nanoTime();

    private Remote(Properties settings) {
        idleMillis = Long.parseLong(settings.getProperty("idle-stop-millis"));
        forceMillis = Long.parseLong(settings.getProperty("force-stop-millis"));
    }

    static void start(File folder, File writes, Properties settings) throws IOException {
        Remote remote = new Remote(settings);
        Events.start(Output.file(writes));
        Dialer.start(folder, settings.getProperty("token"), remote);
        if (remote.idleMillis > 0) {
            thread("copal-run idle stop", remote::stopWhenIdle);
        }
        // Says that we look for notes from now on.
        Files.write(new File(writes, "loaded").toPath(), new byte[0]);
    }

    /** Daemon threads, so they never keep Java alive after Minecraft has ended. */
    static Thread thread(String name, Runnable body) {
        Thread thread = new Thread(body, name);
        thread.setDaemon(true);
        thread.start();
        return thread;
    }

    /**
     * For a loop that must never end: says what went wrong, once. Without memory even that fails.
     */
    static boolean failed(boolean before, String what, Throwable error) {
        try {
            if (!before) {
                System.err.println("[copal-run] " + what + ": " + error);
            }
        } catch (Throwable noMemory) {
            // Nobody can be told.
        }
        return true;
    }

    /**
     * Java is only told to exit when there is no world to lose or no other way. Minecraft would save
     * then too, but it also stops logging, so nobody could tell.
     */
    static void stop() {
        End.asked = true;
        try {
            while (Minecraft.loading()) {
                Thread.sleep(100);
            }
            if (Minecraft.ready()) {
                Minecraft.run("stop");
                stops = true;
                return;
            }
        } catch (Throwable error) {
            if (!stops && !Minecraft.stopping()) {
                System.err.println("[copal-run] The stop command failed, exiting instead: " + error);
            }
        }
        // Asked twice, or it stops by itself. Exiting would get in the way of the last save.
        if (!stops && !Minecraft.stopping()) {
            GameExit.STOPS.set(true);
            end("exit", 0);
        }
    }

    /**
     * `exit` or `halt`, both of which Forge for 1.7 to 1.12 only lets Minecraft and itself do. What we
     * call then is what Java does after asking.
     */
    private static void end(String how, int status) {
        try {
            if (how.equals("exit")) {
                System.exit(status);
            }
            Runtime.getRuntime().halt(status);
        } catch (SecurityException refused) {
            try {
                Method end = Class.forName("java.lang.Shutdown").getDeclaredMethod(how, int.class);
                end.setAccessible(true);
                end.invoke(null, status);
            } catch (ReflectiveOperationException impossible) {
                refused.addSuppressed(impossible);
                throw refused;
            }
        }
    }

    synchronized void count(int change) {
        connected += change;
        lastConnected = System.nanoTime();
        notifyAll();
    }

    /** Nobody may know this server still runs, so it does not wait forever to be found. */
    private void stopWhenIdle() {
        try {
            synchronized (this) {
                while (true) {
                    long left = idleMillis - (System.nanoTime() - lastConnected) / 1_000_000;
                    if (connected > 0) {
                        wait();
                    } else if (left > 0) {
                        wait(left);
                    } else {
                        break;
                    }
                }
            }
            System.err.println("[copal-run] Nobody has been connected for " + idleMillis / 1000 + " s, stopping");
            // On its own thread, because a frozen server never answers the stop command.
            thread("copal-run stop", Remote::stop);
            Thread.sleep(forceMillis);
            System.err.println("[copal-run] The server did not stop, ending it");
            end("halt", 1);
        } catch (InterruptedException impossible) {
            Thread.currentThread().interrupt();
        }
    }
}
