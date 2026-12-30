package copal.run.agent;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutionException;

/** The running server, and what we use of it. */
final class Minecraft {
    private static ClassLoader loader;
    private static String serverClass;
    private static Object server;
    private static volatile Command command;
    private static Stats stats;
    private static String noStats;
    private static volatile String misfit;
    private static volatile boolean ended;

    private static final Object RUNNING = new Object();

    private Minecraft() {}

    private interface Command {
        Object run(String command) throws Throwable;
    }

    /** {@link ServerTransformer} gave this class the field that holds the server. */
    static synchronized void serverIs(ClassLoader definedBy, String name) {
        loader = definedBy;
        serverClass = name;
    }

    static void isGame() {
        misfit = "A game takes no commands";
    }

    static void misfit(String reason) {
        misfit = reason;
        System.err.println("[copal-run] This Minecraft version does not fit: " + reason);
    }

    /**
     * {@code starting}, {@code ready}, {@code stopping}, or {@code misfit: <why>} when commands will
     * never work.
     */
    static String state() {
        if (End.asked || ended || stopping()) {
            return "stopping";
        }
        boolean ready = ready();
        String reason = misfit;
        return reason != null ? "misfit: " + reason : ready ? "ready" : "starting";
    }

    /** Whether it is opening its world, which must not be cut off. */
    static boolean loading() {
        return misfit == null && ServerTransformer.LOADING.equals(System.getProperty(ServerTransformer.STATE));
    }

    /** Also true when this version does not fit, as then nobody can tell. */
    static boolean gotReady() {
        return misfit != null || Boolean.getBoolean(ServerTransformer.STATE);
    }

    static boolean ready() {
        return command != null || find();
    }

    private static synchronized boolean find() {
        if (command != null) {
            return true;
        }
        // Reading the field any sooner would make Java set up Minecraft's class before Minecraft does.
        if (misfit != null || !Boolean.getBoolean(ServerTransformer.STATE)) {
            return false;
        }
        try {
            Class<?> type = Class.forName(serverClass, false, loader);
            server = type.getField(ServerTransformer.SERVER).get(null);
            Command found = findCommand();
            // A server that takes commands is worth having without its stats.
            try {
                stats = new Stats(server);
            } catch (Throwable error) {
                noStats = error.toString();
                System.err.println("[copal-run] No stats for this Minecraft version: " + noStats);
            }
            command = found;
            return true;
        } catch (Throwable error) {
            misfit(error.toString());
            return false;
        }
    }

    /**
     * Minecraft collects every RCON answer in one buffer, so commands go one at a time. A frozen
     * server never answers, so nothing else may need this lock. One that stops would run them on this
     * thread, in the middle of its last save.
     */
    static String run(String line) throws Throwable {
        synchronized (RUNNING) {
            if (stopping()) {
                throw new IllegalStateException("The server is stopping");
            }
            try {
                return (String) command.run(line);
            } catch (InvocationTargetException error) {
                throw error.getCause();
            }
        }
    }

    static boolean hasStats() {
        return command != null && stats != null;
    }

    /** Only once {@link #ready}. */
    static String stats() throws ReflectiveOperationException {
        if (stats == null) {
            throw new NoSuchFieldException(noStats);
        }
        return stats.read();
    }

    /** A name a line. Only when it {@link #hasStats}. */
    static String players() throws ReflectiveOperationException {
        return stats.players();
    }

    static void ended() {
        ended = true;
    }

    /** Whether it is saving its world for the last time. */
    static boolean stopping() {
        return Boolean.getBoolean(ServerTransformer.STOPPING);
    }

    /**
     * RCON reaches the server through an interface, in which only running a command takes a text and
     * returns a text.
     */
    private static Command findCommand() throws ReflectiveOperationException {
        Method method = onlyMethod(server, String.class, String.class);
        Command paper = paperCommand();
        if (paper != null) {
            return paper;
        }
        method.setAccessible(true);
        MainThread main = mainThread();
        if (setPaperSender()) {
            // Bukkit has the main thread run it, and would wait forever if this already was that thread.
            return line -> method.invoke(server, line);
        }
        // Before 1.14 Minecraft runs it on the thread that asks, in the middle of a tick.
        if (main == null) {
            // Most commands get away with that. Saving everything crashes the server or skips chunks.
            return line -> method.invoke(server, line);
        }
        return line -> {
            try {
                return main.run(() -> method.invoke(server, line));
            } catch (ExecutionException error) {
                throw error.getCause();
            }
        };
    }

    /** Null before 1.8, which has no way to run something on it. Saving then goes over the console. */
    private static MainThread mainThread() throws ReflectiveOperationException {
        try {
            return new MainThread(server);
        } catch (NoSuchMethodException before18) {
            Saving.useConsole(server);
            return null;
        }
    }

    /** The one method with this shape in the interfaces of the server. Null returns whatever. */
    static Method onlyMethod(Object server, Class<?> returns, Class<?>... takes) throws NoSuchMethodException {
        Map<String, Method> found = new LinkedHashMap<>();
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Class<?> implemented : type.getInterfaces()) {
                for (Method method : implemented.getMethods()) {
                    if ((returns == null || method.getReturnType() == returns)
                            && Arrays.equals(method.getParameterTypes(), takes)) {
                        found.put(method.getName(), method);
                    }
                }
            }
        }
        if (found.size() != 1) {
            throw new NoSuchMethodException(
                    "expected one method from " + Arrays.toString(takes) + " to " + returns + ", found " + found.values());
        }
        return found.values().iterator().next();
    }

    /**
     * Spigot and Paper run {@code start.sh} on {@code /restart} and after a crash, if there is one.
     * That server would be one nobody knows about, so we have them find none: then they only stop.
     * Again and again, because {@code /reload} reads the setting once more.
     */
    static void forgetRestartScript() {
        try {
            while (!ready()) {
                if (misfit != null) {
                    return;
                }
                Thread.sleep(1000);
            }
            Field script = Class.forName("org.spigotmc.SpigotConfig", true, server.getClass().getClassLoader())
                    .getField("restartScript");
            while (true) {
                script.set(null, "restarted-by-copal-run-only");
                Thread.sleep(1000);
            }
        } catch (ClassNotFoundException | InterruptedException notSpigot) {
            // Nothing to forget.
        } catch (ReflectiveOperationException error) {
            System.err.println("[copal-run] This server may restart outside of copal-run: " + error);
        }
    }

    /**
     * Paper before 1.20 creates the sender of RCON commands only when {@code server.properties} turns
     * RCON on, and fails every command without it. Returns whether this is a server of that kind.
     */
    private static boolean setPaperSender() throws ReflectiveOperationException {
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (!field.getType().getName().equals("org.bukkit.command.RemoteConsoleCommandSender")) {
                    continue;
                }
                field.setAccessible(true);
                if (field.get(server) == null) {
                    field.set(server, paperSender(field.getType().getClassLoader()));
                }
                return true;
            }
        }
        return false;
    }

    private static Object paperSender(ClassLoader bukkit) throws ReflectiveOperationException {
        Object craftServer = Class.forName("org.bukkit.Bukkit", true, bukkit).getMethod("getServer").invoke(null);
        String name = craftServer.getClass().getPackage().getName() + ".command.CraftRemoteConsoleCommandSender";
        Constructor<?> constructor = Class.forName(name, true, bukkit).getConstructors()[0];
        if (constructor.getParameterTypes().length == 0) {
            // Up to at least 1.8.8.
            return constructor.newInstance();
        }
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (field.getType() == constructor.getParameterTypes()[0]) {
                    field.setAccessible(true);
                    return constructor.newInstance(field.get(server));
                }
            }
        }
        throw new NoSuchFieldException("the server has no " + constructor.getParameterTypes()[0].getName());
    }

    /**
     * Paper since 1.20 refuses the usual method. Its own also takes the sender, which is made from
     * the server and an address.
     */
    private static Command paperCommand() {
        for (Method method : server.getClass().getMethods()) {
            Class<?>[] takes = method.getParameterTypes();
            if (method.getReturnType() != String.class || takes.length != 2 || takes[1] != String.class) {
                continue;
            }
            for (Constructor<?> sender : takes[0].getConstructors()) {
                Class<?>[] madeFrom = sender.getParameterTypes();
                if (madeFrom.length == 2
                        && madeFrom[0].isInstance(server)
                        && madeFrom[1] == SocketAddress.class) {
                    SocketAddress address = new InetSocketAddress("127.0.0.1", 0);
                    return line -> method.invoke(server, sender.newInstance(server, address), line);
                }
            }
        }
        return null;
    }
}
