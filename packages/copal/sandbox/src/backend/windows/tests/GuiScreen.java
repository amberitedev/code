package net.minecraft.client.gui;

import java.net.URI;

/**
 * Opens a link by the name that old Forge has for it. Java runs this from its source, so like there nobody but
 * the loader of this class finds the others in it.
 */
public class GuiScreen {
    private static class First extends RuntimeException {}

    private static class Second extends RuntimeException {}

    private boolean isTaken = true;

    public static void main(String[] args) {
        GuiScreen screen = new GuiScreen();
        screen.func_175282_a(URI.create("https://example.com"));
        System.out.println(screen.isTaken ? "taken" : screen.getProblem(args.length == 0));
    }

    private void func_175282_a(URI link) {
        isTaken = false;
    }

    /** To work out again what this leads to, somebody has to load both. */
    private RuntimeException getProblem(boolean isFirst) {
        RuntimeException problem = isFirst ? new First() : new Second();
        return problem;
    }
}
