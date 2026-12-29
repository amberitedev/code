package copal.run.agent;

import java.io.File;
import java.io.InputStream;
import java.lang.instrument.Instrumentation;
import java.nio.file.Files;
import java.util.Properties;

/** Loaded by Java before Minecraft. Its one argument is the run folder. */
public final class Agent {
    private Agent() {}

    public static void premain(String runFolder, Instrumentation instrumentation) {
        // Java refuses to start when this method throws, and Minecraft matters more than we do.
        try {
            // The output is a file. Paper would look for a terminal anyway, even while it shuts down,
            // and that can crash Java.
            System.setProperty("terminal.jline", "false");
            File folder = new File(runFolder);
            Properties settings = new Properties();
            try (InputStream file = Files.newInputStream(new File(folder, "agent.properties").toPath())) {
                settings.load(file);
            }
            End.watch(folder);
            if (Boolean.parseBoolean(settings.getProperty("game"))) {
                Minecraft.isGame();
            } else {
                instrumentation.addTransformer(new ServerTransformer());
                instrumentation.addTransformer(new SavingTransformer());
                instrumentation.addTransformer(new ChunkWriterTransformer());
                instrumentation.addTransformer(new SafeWriteTransformer());
                Remote.thread("copal-run restart script", Minecraft::forgetRestartScript);
            }
            Output.keepSmall(folder, Long.parseLong(settings.getProperty("output-limit")));
            Remote.start(folder, settings);
        } catch (Throwable error) {
            System.err.println("[copal-run] Not connected to this server: " + error);
        }
    }
}
