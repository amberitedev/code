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
 * What the launcher keeps from the command line, because other programs can read that: options with
 * secrets, and the main class with what it gets. {@code command_line.rs} writes it, and starts this class
 * instead.
 */
public final class CommandLine {
    private static final String FILE = "modrinth.sandboxagent.commandline";

    private static String[] main;

    /** Before anything looks at the options. The file stays: a game that starts itself again needs it too. */
    static void load() throws IOException {
        String file = System.getProperty(FILE);
        if (file == null) {
            return;
        }
        // The options, an empty one, and the rest
        String text = new String(Files.readAllBytes(Paths.get(file)), StandardCharsets.UTF_8);
        String[] all = text.split("\0", -1);
        int at = 0;
        for (; !all[at].isEmpty(); at++) {
            String[] option = all[at].split("=", 2);
            System.setProperty(option[0], option.length == 2 ? option[1] : "");
        }
        main = Arrays.copyOfRange(all, at + 1, all.length);
    }

    public static void main(String[] args) throws Throwable {
        if (main == null) {
            // There is no agent without a sandbox, and the real token of the player is in there then
            load();
            Path file = Paths.get(System.getProperty(FILE));
            try {
                Files.delete(file);
            } catch (IOException e) {
                System.err.println("The launcher has to delete what this game started with: " + e);
            }
        }
        Method method = Class.forName(main[0]).getMethod("main", String[].class);
        method.setAccessible(true);
        try {
            method.invoke(null, (Object) Arrays.copyOfRange(main, 1, main.length));
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }
}
