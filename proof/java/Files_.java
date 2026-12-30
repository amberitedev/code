package copal.run.agent;
import java.io.*; import java.nio.channels.*; import java.nio.file.*;
final class Files_ {
    static Path d; static int n;
    static void write(File f, String s) throws IOException { try (FileOutputStream o = new FileOutputStream(f)) { o.write(s.getBytes("UTF-8")); } }
    static String read(File f) throws IOException { try (FileInputStream i = new FileInputStream(f)) { return new String(Verify.all(i), "UTF-8"); } }
    static void save(File f, String s) throws IOException { File w = SafeWrite.start(f); write(w, s); SafeWrite.finish(w, f); }
    static void is(String what, String got, String want, Path beside, boolean left) throws IOException {
        boolean there = Files.exists(beside); System.out.println((got.equals(want) && there == left ? "ok    " : "WRONG ") + what + ": " + got + (there ? ", left one" : "")); }
    public static void main(String[] a) throws Exception {
        d = Files.createTempDirectory("sw"); File f = d.resolve("a.dat").toFile(); Path b = d.resolve("a.dat.copal-run");
        save(f, "one"); is("a new file", read(f), "one", b, false);
        save(f, "two"); is("an old file", read(f), "two", b, false);
        Files.write(b, "older".getBytes()); save(f, "three"); is("a leftover", read(f), "three", b, false);
        Thread.currentThread().interrupt(); save(f, "four"); boolean still = Thread.interrupted(); is("interrupted (" + still + ")", read(f), "four", b, false);
        try (FileInputStream reads = new FileInputStream(f)) { save(f, "five"); is("somebody reads it", read(f), "five", b, false); }
        try (FileInputStream reads = new FileInputStream(f)) { Thread.currentThread().interrupt(); save(f, "5b"); Thread.interrupted(); is("read and interrupted", read(f), "5b", b, false); }
        Files.write(b, "older".getBytes());
        try (RandomAccessFile holds = new RandomAccessFile(b.toFile(), "rw")) { save(f, "six"); is("somebody holds the leftover", read(f), "six", b, System.getProperty("os.name").startsWith("Win")); }
        save(f, "seven"); is("and then not any more", read(f), "seven", b, false);
        File w = SafeWrite.start(f); write(w, "ha"); is("cut off before the end", read(f), "seven", b, true);
        save(f, "eight"); is("after that", read(f), "eight", b, false);
        w = SafeWrite.start(f); w.delete(); boolean told = false; try { SafeWrite.finish(w, f); } catch (IOException gone) { told = true; } is("the new file is gone (told " + told + ")", read(f), "eight", b, true);
        w = SafeWrite.start(f); told = false; try { SafeWrite.finish(w, f); } catch (IOException gone) { told = true; } is("the new file is empty (told " + told + ")", read(f), "eight", b, true);
        File odd = new File(d.toFile(), "mymod:data.dat"); save(odd, "nine"); System.out.println((read(odd).equals("nine") ? "ok    " : "WRONG ") + "a name with a colon: " + read(odd));
        File temp = Files.createTempFile(d, "level", ".dat").toFile(); File s = SafeWrite.start(temp); System.out.println((s.equals(temp) ? "ok    " : "WRONG ") + "Minecraft's own temporary file is written itself"); SafeWrite.finish(s, temp);
        try (FileSystem zip = FileSystems.newFileSystem(java.net.URI.create("jar:" + d.resolve("z.zip").toUri()), java.util.Collections.singletonMap("create", "true"))) {
            Path z = zip.getPath("/x"); Path ws = SafeWrite.start(z); Files.write(ws, "ten".getBytes()); SafeWrite.finish(ws, z); System.out.println((new String(Files.readAllBytes(z)).equals("ten") ? "ok    " : "WRONG ") + "in a zip"); }
        if (!System.getProperty("os.name").startsWith("Win")) {
            Files.setPosixFilePermissions(f.toPath(), java.nio.file.attribute.PosixFilePermissions.fromString("rw-------")); save(f, "p");
            System.out.println("permissions " + java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(f.toPath())));
            Path link = d.resolve("l.dat"); Files.createSymbolicLink(link, f.toPath()); save(link.toFile(), "linked"); System.out.println((Files.isSymbolicLink(link) && read(f).equals("linked") ? "ok    " : "WRONG ") + "a link stays");
        }
        try (java.util.stream.Stream<Path> l = Files.list(d)) { l.forEach(p -> System.out.println("  left: " + p.getFileName())); }
    }
}
