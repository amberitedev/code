package com.modrinth.sandboxagent;

import java.io.IOException;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Arrays;

/**
 * What the launcher keeps from the command line, because macOS shows that to every other sandbox: options
 * with secrets, and the main class with what it gets. {@code relay.rs} writes it into the folder of this
 * sandbox, and starts this class instead.
 */
public final class CommandLine {
    private static String[] main;

    /** Before anything looks at the options. */
    static void load() throws IOException {
        String folder = System.getProperty(Relay.FOLDER);
        if (folder == null) {
            return;
        }
        Path file = Paths.get(folder, "command-line");
        if (!Files.exists(file)) {
            return;
        }
        // The options, an empty one, and the rest
        String[] all = new String(Files.readAllBytes(file), StandardCharsets.UTF_8).split("\0", -1);
        int at = 0;
        for (; !all[at].isEmpty(); at++) {
            String[] option = all[at].split("=", 2);
            System.setProperty(option[0], option.length == 2 ? option[1] : "");
        }
        main = Arrays.copyOfRange(all, at + 1, all.length);
    }

    public static void main(String[] args) throws Throwable {
        Method method = Class.forName(main[0]).getMethod("main", String[].class);
        method.setAccessible(true);
        try {
            method.invoke(null, (Object) Arrays.copyOfRange(main, 1, main.length));
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }
}
