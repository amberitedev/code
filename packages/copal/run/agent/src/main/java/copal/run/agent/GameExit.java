package copal.run.agent;

import java.lang.instrument.Instrumentation;
import java.lang.reflect.Method;
import java.util.Collections;
import java.util.Map;
import java.util.Set;

/**
 * Ends a game that is stopped as soon as Java is done, without the cleanup of its libraries. OpenAL 1.23,
 * which comes with Minecraft 1.20.2 to 1.21.11, crashes in that on Windows when any sound is still open.
 * Minecraft closes its own only when the player quits, and mods can have more.
 */
final class GameExit {
    /** After Java's own, of which the second runs the shutdown hooks. Minecraft saves in one of those. */
    private static final int LAST_STEP = 9;
    private static final long THIS_PROCESS = -1;

    /** Whether this thread stops the game. An exit for another reason keeps its exit code. */
    static final ThreadLocal<Boolean> STOPS = ThreadLocal.withInitial(() -> false);

    private GameExit() {}

    static void prepare(Instrumentation java) {
        try {
            openJavaLang(java);
            Method add = Class.forName("java.lang.Shutdown")
                    .getDeclaredMethod("add", int.class, boolean.class, Runnable.class);
            add.setAccessible(true);
            Runnable end = () -> {
                if (STOPS.get()) {
                    endNow(java);
                }
            };
            add.invoke(null, LAST_STEP, false, end);
        } catch (ReflectiveOperationException | RuntimeException error) {
            System.err.println("[copal-run] This game may seem to have crashed when it is stopped: " + error);
        }
    }

    /** From Java 9 on it is closed to us. */
    private static void openJavaLang(Instrumentation java) throws ReflectiveOperationException {
        Class<?> module;
        try {
            module = Class.forName("java.lang.Module");
        } catch (ClassNotFoundException java8) {
            return;
        }
        Method moduleOf = Class.class.getMethod("getModule");
        Map<String, Set<Object>> opens =
                Collections.singletonMap("java.lang", Collections.singleton(moduleOf.invoke(GameExit.class)));
        Instrumentation.class
                .getMethod("redefineModule", module, Set.class, Map.class, Map.class, Set.class, Map.class)
                .invoke(java, moduleOf.invoke(Object.class), Collections.emptySet(), Collections.emptyMap(), opens,
                        Collections.emptySet(), Collections.emptyMap());
    }

    private static void endNow(Instrumentation java) {
        for (Class<?> loaded : java.getAllLoadedClasses()) {
            if (loaded.getName().equals("org.lwjgl.system.JNI")) {
                try {
                    endNow(loaded);
                } catch (ClassNotFoundException | NoSuchMethodException newer) {
                    // So its OpenAL is newer too, and can be open at the end.
                } catch (ReflectiveOperationException | LinkageError error) {
                    System.err.println("[copal-run] This game may seem to have crashed: " + error);
                }
            }
        }
    }

    private static void endNow(Class<?> jni) throws ReflectiveOperationException {
        Class<?> windows = Class.forName("org.lwjgl.system.windows.WinBase", true, jni.getClassLoader());
        Method addressOf = windows.getMethod("GetProcAddress", long.class, CharSequence.class);
        Object kernel = windows.getMethod("GetModuleHandle", CharSequence.class).invoke(null, "kernel32");
        Object terminate = addressOf.invoke(null, kernel, "TerminateProcess");
        jni.getMethod("invokePI", long.class, int.class, long.class).invoke(null, THIS_PROCESS, 0, terminate);
    }
}
