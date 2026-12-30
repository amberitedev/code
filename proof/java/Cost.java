package copal.run.agent;
import java.io.*; import java.nio.file.*;
/** What one save takes: straight over the old file, and our way. Turns are mixed, so both see the same disk. */
final class Cost {
    public static void main(String[] a) throws Exception {
        Path d = Files.createTempDirectory(Paths.get(a[0]), "cost"); byte[] b = new byte[Integer.parseInt(a[1])]; new java.util.Random(1).nextBytes(b); int n = Integer.parseInt(a[2]);
        long[] plain = new long[n], ours = new long[n]; File p = d.resolve("p").toFile(), o = d.resolve("o").toFile();
        for (int i = 0; i < n; i++) {
            long s = System.nanoTime(); try (FileOutputStream out = new FileOutputStream(p)) { out.write(b); } plain[i] = System.nanoTime() - s;
            s = System.nanoTime(); File w = SafeWrite.start(o); try (FileOutputStream out = new FileOutputStream(w)) { out.write(b); } SafeWrite.finish(w, o); ours[i] = System.nanoTime() - s;
        }
        java.util.Arrays.sort(plain); java.util.Arrays.sort(ours);
        System.out.printf(java.util.Locale.ROOT, "%d bytes: middle %.2f ms -> %.2f ms, worst 1%% %.2f ms -> %.2f ms%n", b.length, plain[n / 2] / 1e6, ours[n / 2] / 1e6, plain[n * 99 / 100] / 1e6, ours[n * 99 / 100] / 1e6);
        Files.delete(p.toPath()); Files.delete(o.toPath()); Files.delete(d);
    }
}
