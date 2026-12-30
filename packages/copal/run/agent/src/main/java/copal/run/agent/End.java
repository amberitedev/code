package copal.run.agent;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/**
 * Leaves a note about how the server ended, as its exit code says nothing: Minecraft also ends with
 * 0 after a crash. No note means that Java had no chance to write one. {@code src/end.rs} reads it.
 */
final class End {
    /** Whether we were asked to stop the server. */
    static volatile boolean asked;

    private End() {}

    /** {@code recorded} is gone once another server has started in the same run folder. */
    static void watch(File folder, File recorded) {
        // By name, because the clock may change.
        Set<String> earlier = new HashSet<>(Arrays.asList(reports()));
        Runtime.getRuntime().addShutdownHook(new Thread(() -> {
            try {
                if (recorded.exists()) {
                    write(folder, end(earlier));
                }
            } catch (Throwable error) {
                System.err.println("[copal-run] Could not note how the server ended: " + error);
            }
            Minecraft.ended();
            Events.state();
        }, "copal-run end"));
    }

    private static String end(Set<String> earlier) {
        if (asked) {
            return "asked";
        }
        String report = "";
        // Their names have the time in them, so this ends with the latest.
        String[] all = reports();
        Arrays.sort(all);
        for (String name : all) {
            if (!earlier.contains(name)) {
                report = new File("crash-reports", name).getAbsolutePath();
            }
        }
        if (!Minecraft.gotReady()) {
            return "never ready\n" + report;
        }
        return report.isEmpty() ? "stopped" : "crashed\n" + report;
    }

    private static String[] reports() {
        String[] reports = new File("crash-reports").list((folder, name) -> name.endsWith(".txt"));
        return reports == null ? new String[0] : reports;
    }

    private static void write(File folder, String end) throws IOException {
        File written = new File(folder, "end.new");
        Files.write(written.toPath(), end.getBytes(StandardCharsets.UTF_8));
        Files.move(written.toPath(), new File(folder, "end").toPath(), StandardCopyOption.ATOMIC_MOVE);
    }
}
