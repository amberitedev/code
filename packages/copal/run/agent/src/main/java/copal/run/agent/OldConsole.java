package copal.run.agent;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The console of Minecraft before 1.8, where nothing else runs on the main thread for us. What is
 * typed waits for the next tick, and the answer is only printed.
 */
final class OldConsole {
    private final Object server;
    private final Method type;
    private Output.Listener last;

    OldConsole(Object server) throws NoSuchMethodException {
        this.server = server;
        type = typeMethod(server.getClass());
        type.setAccessible(true);
    }

    /** It takes the line and who typed it, which can be the server itself. */
    private static Method typeMethod(Class<?> server) throws NoSuchMethodException {
        Map<String, Method> found = new LinkedHashMap<>();
        for (Class<?> type = server; type != null; type = type.getSuperclass()) {
            for (Method method : type.getDeclaredMethods()) {
                Class<?>[] takes = method.getParameterTypes();
                if (method.getReturnType() == void.class
                        && !Modifier.isStatic(method.getModifiers())
                        && takes.length == 2
                        && takes[0] == String.class
                        && takes[1].isInterface()
                        && takes[1].isAssignableFrom(server)) {
                    found.putIfAbsent(method.getName(), method);
                }
            }
        }
        if (found.size() != 1) {
            throw new NoSuchMethodException("expected one method that takes a console command, found " + found.values());
        }
        return found.values().iterator().next();
    }

    private void type(String line) throws Throwable {
        if (Minecraft.stopping()) {
            throw new IllegalStateException("The server is stopping");
        }
        try {
            type.invoke(server, line, server);
        } catch (InvocationTargetException error) {
            throw error.getCause();
        }
    }

    /**
     * Types the line, and waits at most this long until one of these answers is printed. Returns that
     * whole line.
     */
    String type(String line, long millis, String... answers) throws Throwable {
        last = Output.listen(answer(answers));
        type(line);
        long started = System.nanoTime();
        while (!last.hears(100)) {
            if (Minecraft.stopping()) {
                throw new IllegalStateException("The server is stopping");
            }
            if (System.nanoTime() - started > millis * 1_000_000) {
                throw new IllegalStateException("The server did not answer " + line + " in " + millis / 1000 + " s");
            }
        }
        return last.heard();
    }

    /**
     * A server that froze still runs what was typed before, in order. Until it has answered the last of
     * that, an earlier answer could pass for a new one.
     */
    void failIfBehind() {
        if (last != null && last.heard() == null) {
            throw new IllegalStateException("The server has not answered the last command yet");
        }
    }

    /**
     * Such as {@code [12:00:00] [Server thread/INFO]: Saved the world}, or before 1.7 {@code 2013-07-01
     * 12:00:00 [INFO] Saved the world}. Right after that, as players can write these words too. Spigot
     * puts who typed it before its own answers.
     */
    private static Pattern answer(String... answers) {
        StringBuilder any = new StringBuilder();
        for (String answer : answers) {
            any.append(any.length() == 0 ? "" : "|").append(Pattern.quote(answer));
        }
        return Pattern.compile("((\\[[^\\]]*\\] ?)+:|[\\d: -]+\\[INFO\\]) (CONSOLE: )?(" + any + ")");
    }
}
