package copal.run.agent;

import java.io.File;
import java.io.InputStream;
import java.lang.instrument.Instrumentation;
import java.nio.file.Files;
import java.util.Properties;

/** Loaded by Java before Minecraft. Told which start this is, and the run folder. */
public final class Agent {
    private static final String RECORDED = "recorded-";
    private static final long RECORDED_WITHIN_NANOS = 30_000_000_000L;

    private Agent() {}

    public static void premain(String told, Instrumentation instrumentation) {
        int comma = told.indexOf(',');
        String start = told.substring(0, comma);
        File runFolder = new File(told.substring(comma + 1));
        // A sandbox may close the rest of it to us.
        File folder = new File(runFolder, "agent");
        File writes = new File(runFolder, "java");
        File recorded = new File(folder, RECORDED + start);
        if (!isRecorded(recorded)) {
            System.err.println("[copal-run] Nobody wrote down that this Java runs, so it ends");
            Runtime.getRuntime().halt(1);
        }
        // Java refuses to start when this method throws, and Minecraft matters more than we do.
        try {
            // The output is a file. Paper would look for a terminal anyway, even while it shuts down,
            // and that can crash Java.
            System.setProperty("terminal.jline", "false");
            Properties settings = new Properties();
            try (InputStream file = Files.newInputStream(new File(folder, "agent.properties").toPath())) {
                settings.load(file);
            }
            boolean game = Boolean.parseBoolean(settings.getProperty("game"));
            // People may play one game twice at once.
            if (!game && !FolderLock.take(start)) {
                System.err.println("[copal-run] Another server runs in this folder already, so this one ends");
                Runtime.getRuntime().halt(1);
            }
            End.watch(writes, recorded);
            if (game) {
                Minecraft.isGame();
                if (System.getProperty("os.name").startsWith("Windows")) {
                    GameExit.prepare(instrumentation);
                }
            } else {
                System.setIn(new NoInput());
                instrumentation.addTransformer(new ServerTransformer());
                instrumentation.addTransformer(new SavingTransformer());
                instrumentation.addTransformer(new ChunkWriter());
                instrumentation.addTransformer(new ChunkWriterTransformer());
                instrumentation.addTransformer(new SafeWriteTransformer());
                instrumentation.addTransformer(new LoadingTransformer());
                Remote.thread("copal-run restart script", Minecraft::forgetRestartScript);
            }
            Output.keepSmall(writes, Long.parseLong(settings.getProperty("output-limit")));
            Remote.start(folder, writes, settings);
        } catch (Throwable error) {
            System.err.println("[copal-run] Not connected to this server: " + error);
        }
    }

    /**
     * The program that started us may have crashed before it wrote down which process we are. Then
     * nobody can find this server, and the next start would run a second one on the same world. So
     * Minecraft waits for the note that comes after that.
     */
    private static boolean isRecorded(File note) {
        long started = System.nanoTime();
        while (!note.exists()) {
            if (System.nanoTime() - started > RECORDED_WITHIN_NANOS) {
                return false;
            }
            try {
                Thread.sleep(10);
            } catch (InterruptedException stop) {
                return false;
            }
        }
        return true;
    }
}
