package copal.run.agent;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * What every connected program hears without asking. Each says how something is now, not what
 * happened, so a program that connects later only needs the latest of each kind.
 */
final class Events {
    private static final int STATE = 10;
    private static final int PLAYERS = 11;
    private static final int STATS = 12;
    private static final int SAVING = 13;
    private static final int PRINTED = 14;

    private static final long LOOK_MILLIS = 100;
    /** Every how many looks it also asks Minecraft how it is doing. */
    private static final int STATS_LOOKS = 10;

    private static final Map<Integer, byte[]> latest = new TreeMap<>();
    private static final Set<Connection> connections = new HashSet<>();

    /** A flag and no more, so that printing never waits for us. */
    private static volatile boolean printed;

    private Events() {}

    static void start() {
        Remote.thread("copal-run events", Events::look);
    }

    static synchronized void tell(Connection connection) {
        connections.add(connection);
        latest.forEach(connection::tell);
    }

    static synchronized void forget(Connection connection) {
        connections.remove(connection);
    }

    /** There is something new in the output. Its file has it, so nothing is lost or sent twice. */
    static void printed() {
        printed = true;
    }

    static void savingIs(boolean paused) {
        set(SAVING, paused ? "paused" : "on");
    }

    static void state() {
        set(STATE, Minecraft.state());
    }

    private static synchronized void set(int kind, String content) {
        byte[] now = content.getBytes(StandardCharsets.UTF_8);
        byte[] before = latest.put(kind, now);
        if (kind == PRINTED || !Arrays.equals(before, now)) {
            for (Connection connection : connections) {
                connection.tell(kind, now);
            }
        }
    }

    private static void look() {
        boolean failed = false;
        for (int looks = 0; ; looks++) {
            try {
                Thread.sleep(LOOK_MILLIS);
                if (printed) {
                    printed = false;
                    set(PRINTED, "");
                }
                if (looks % STATS_LOOKS == 0) {
                    Minecraft.seeWhetherItStops();
                }
                state();
                if (looks % STATS_LOOKS == 0 && Minecraft.hasStats()) {
                    set(PLAYERS, Minecraft.players());
                    set(STATS, Minecraft.stats());
                }
                failed = false;
            } catch (Throwable error) {
                if (!failed) {
                    System.err.println("[copal-run] Could not see how the server is doing: " + error);
                }
                failed = true;
            }
        }
    }
}
