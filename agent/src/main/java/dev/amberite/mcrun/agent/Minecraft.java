package dev.amberite.mcrun.agent;

import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.util.LinkedHashMap;
import java.util.Map;

/** The running server, and the method its own RCON calls to run a command. */
final class Minecraft {
    private static ClassLoader loader;
    private static String serverClass;
    private static Object server;
    private static Command command;
    private static volatile String misfit;

    private Minecraft() {}

    private interface Command {
        Object run(String command) throws ReflectiveOperationException;
    }

    /** {@link ServerTransformer} gave this class the field that holds the server. */
    static synchronized void serverIs(ClassLoader definedBy, String name) {
        loader = definedBy;
        serverClass = name;
    }

    static void misfit(String reason) {
        misfit = reason;
        System.err.println("[mcrun] This Minecraft version does not fit: " + reason);
    }

    /** {@code starting}, {@code ready}, or {@code misfit: <why>} when commands will never work. */
    static String state() {
        boolean ready = ready();
        String reason = misfit;
        return reason != null ? "misfit: " + reason : ready ? "ready" : "starting";
    }

    /** Whether it is opening its world, which must not be cut off. */
    static boolean loading() {
        return misfit == null && ServerTransformer.LOADING.equals(System.getProperty(ServerTransformer.STATE));
    }

    static synchronized boolean ready() {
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
            command = findCommand();
            return true;
        } catch (Throwable error) {
            misfit(error.toString());
            return false;
        }
    }

    /** Minecraft collects every RCON answer in one buffer, so commands go one at a time. */
    static synchronized String run(String line) throws Throwable {
        try {
            return (String) command.run(line);
        } catch (InvocationTargetException error) {
            throw error.getCause();
        }
    }

    /**
     * RCON reaches the server through an interface, in which only running a command takes a text and
     * returns a text.
     */
    private static Command findCommand() throws ReflectiveOperationException {
        Map<String, Method> found = new LinkedHashMap<>();
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Class<?> implemented : type.getInterfaces()) {
                for (Method method : implemented.getMethods()) {
                    Class<?>[] takes = method.getParameterTypes();
                    if (method.getReturnType() == String.class && takes.length == 1 && takes[0] == String.class) {
                        found.put(method.getName(), method);
                    }
                }
            }
        }
        if (found.size() != 1) {
            throw new NoSuchMethodException("expected one command method, found " + found.values());
        }
        Method method = found.values().iterator().next();
        Command paper = paperCommand();
        if (paper != null) {
            return paper;
        }
        setPaperSender();
        method.setAccessible(true);
        return line -> method.invoke(server, line);
    }

    /**
     * Paper before 1.20 creates the sender of RCON commands only when {@code server.properties} turns
     * RCON on, and fails every command without it.
     */
    private static void setPaperSender() throws ReflectiveOperationException {
        for (Class<?> type = server.getClass(); type != null; type = type.getSuperclass()) {
            for (Field field : type.getDeclaredFields()) {
                if (!field.getType().getName().equals("org.bukkit.command.RemoteConsoleCommandSender")) {
                    continue;
                }
                field.setAccessible(true);
                if (field.get(server) == null) {
                    field.set(server, paperSender(field.getType().getClassLoader()));
                }
                return;
            }
        }
    }

    private static Object paperSender(ClassLoader bukkit) throws ReflectiveOperationException {
        Object craftServer = Class.forName("org.bukkit.Bukkit", true, bukkit).getMethod("getServer").invoke(null);
        String name = craftServer.getClass().getPackage().getName() + ".command.CraftRemoteConsoleCommandSender";
        Constructor<?> constructor = Class.forName(name, true, bukkit).getConstructors()[0];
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
