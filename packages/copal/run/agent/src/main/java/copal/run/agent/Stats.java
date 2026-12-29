package copal.run.agent;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.ArrayList;
import java.util.List;

/**
 * Who is online and how well the server keeps up, from what Minecraft keeps for itself. Reading it
 * waits for nothing, so it also answers while the server is frozen.
 */
final class Stats {
    /** Minecraft keeps how long each of its last 100 ticks took, each in the place of the oldest. */
    private static final int TICKS = 100;

    /** After this long without a sample, whatever takes them waits for a frozen server. */
    private static final long OLD_NANOS = 5_000_000_000L;

    /** Ticks per second are counted over this many samples, a second apart. */
    private static final int SAMPLES = 5;

    private final Object server;
    private final Method playerNames;
    private final Field tickTimes;
    private final MainThread main;
    private long[] seen;
    private final List<long[]> samples = new ArrayList<>();

    Stats(Object server) throws ReflectiveOperationException {
        this.server = server;
        playerNames = Minecraft.onlyMethod(server, String[].class);
        playerNames.setAccessible(true);
        tickTimes = findTickTimes(server);
        main = new MainThread(server);
        seen = tickTimes();
        samples.add(new long[] {System.nanoTime(), 0});
        Remote.thread("copal-run ticks", this::countTicks);
    }

    boolean stopping() {
        return main.stopping();
    }

    private static Field findTickTimes(Object server) throws ReflectiveOperationException {
        List<Field> found = new ArrayList<>();
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (field.getType() != long[].class || Modifier.isStatic(field.getModifiers())) {
                    continue;
                }
                field.setAccessible(true);
                long[] value = (long[]) field.get(server);
                if (value != null && value.length == TICKS) {
                    found.add(field);
                }
            }
        }
        if (found.size() != 1) {
            throw new NoSuchFieldException("expected one list of tick times, found " + found);
        }
        return found.get(0);
    }

    private long[] tickTimes() throws IllegalAccessException {
        return ((long[]) tickTimes.get(server)).clone();
    }

    /**
     * Every tick changes one time, and no two ticks take the same time to the nanosecond. Before 1.14
     * asking the main thread waits while the server is frozen, so nothing else may do it here.
     */
    private void countTicks() {
        boolean failed = false;
        while (true) {
            try {
                Thread.sleep(1000);
                main.ask();
                Minecraft.seeWhetherItStops();
                long[] now = tickTimes();
                long changed = 0;
                for (int tick = 0; tick < TICKS; tick++) {
                    changed += now[tick] == seen[tick] ? 0 : 1;
                }
                seen = now;
                synchronized (samples) {
                    long before = samples.get(samples.size() - 1)[1];
                    samples.add(new long[] {System.nanoTime(), before + changed});
                    if (samples.size() > SAMPLES + 1) {
                        samples.remove(0);
                    }
                }
            } catch (Throwable error) {
                failed = Remote.failed(failed, "The stats are off for now", error);
            }
        }
    }

    private double ticksPerSecond() {
        synchronized (samples) {
            long[] first = samples.get(0);
            long[] last = samples.get(samples.size() - 1);
            boolean old = System.nanoTime() - last[0] > OLD_NANOS;
            return last == first || old ? 0 : (last[1] - first[1]) * 1e9 / (last[0] - first[0]);
        }
    }

    /**
     * Ticks per second, average and longest tick in nanoseconds, used and most memory in bytes, for how
     * long it is frozen in nanoseconds, then a name a line.
     */
    String read() throws ReflectiveOperationException {
        long sum = 0;
        long longest = 0;
        int ticks = 0;
        for (long time : tickTimes()) {
            sum += time;
            longest = Math.max(longest, time);
            ticks += time == 0 ? 0 : 1;
        }
        Runtime java = Runtime.getRuntime();
        StringBuilder text = new StringBuilder()
                .append(ticksPerSecond()).append(' ')
                .append(sum / Math.max(ticks, 1)).append(' ')
                .append(longest).append(' ')
                .append(java.totalMemory() - java.freeMemory()).append(' ')
                .append(java.maxMemory()).append(' ')
                .append(main.frozenNanos());
        String players = players();
        return players.isEmpty() ? text.toString() : text.append('\n').append(players).toString();
    }

    String players() throws ReflectiveOperationException {
        List<String> names = new ArrayList<>();
        for (String name : playerNames()) {
            if (name != null) {
                // Old servers that do not check accounts let any name in.
                names.add(name.replace('\n', ' '));
            }
        }
        return String.join("\n", names);
    }

    /** Minecraft does not expect other threads here, so somebody who joins or leaves can trip it. */
    private String[] playerNames() throws ReflectiveOperationException {
        for (int attempt = 1; ; attempt++) {
            try {
                return (String[]) playerNames.invoke(server);
            } catch (InvocationTargetException error) {
                if (attempt == 5) {
                    throw error;
                }
            }
        }
    }
}
