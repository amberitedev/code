package copal.run.agent;

import java.io.InputStream;
import java.io.InterruptedIOException;

/**
 * Nobody can type, and an input that has ended says so right away. Old Bukkit then asks for the next
 * line again and again, which keeps a processor busy, and 1.7.10 runs each as an empty command. This
 * one never answers.
 */
final class NoInput extends InputStream {
    @Override
    public int read() throws InterruptedIOException {
        try {
            while (true) {
                Thread.sleep(Long.MAX_VALUE);
            }
        } catch (InterruptedException stop) {
            throw new InterruptedIOException();
        }
    }
}
