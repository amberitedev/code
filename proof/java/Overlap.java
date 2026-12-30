package copal.run.agent;
import java.io.*; import java.nio.file.*;
/** Two threads that save one file at the same time, for some seconds. Counts how often the file is empty once both are done. */
final class Overlap {
    public static void main(String[] a) throws Exception {
        Path d = Files.createTempDirectory("overlap"); File f = d.resolve("a.dat").toFile(); byte[] b = new byte[3000]; int empty = 0, short_ = 0, rounds = 0, failed[] = new int[1]; boolean plain = a[0].equals("plain");
        for (long end = System.nanoTime() + 15_000_000_000L; System.nanoTime() < end; rounds++) {
            Thread[] t = new Thread[2]; java.util.concurrent.CyclicBarrier go = new java.util.concurrent.CyclicBarrier(2);
            for (int i = 0; i < 2; i++) { (t[i] = new Thread(() -> { try { go.await(); for (int k = 0; k < 3; k++) { File w = plain ? f : SafeWrite.start(f); try (FileOutputStream o = new FileOutputStream(w)) { o.write(b); } if (!plain) SafeWrite.finish(w, f); } } catch (Exception e) { synchronized (failed) { failed[0]++; } } })).start(); }
            for (Thread x : t) x.join();
            if (f.length() == 0) empty++; else if (f.length() < b.length) short_++;
        }
        System.out.println(a[0] + ": " + rounds + " rounds, empty " + empty + ", too short " + short_ + ", saves that failed " + failed[0]);
    }
}
