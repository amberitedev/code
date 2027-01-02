package copal.run.agent;

import java.io.Closeable;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Two Windows pipes, one each way, that a program made for this server alone. {@code src/pipe.rs} is
 * the other end.
 *
 * <p>Closing {@link #in} waits for as long as another thread reads from it, and {@link #out} for as
 * long as another writes. So the thread that reads closes it all, and any other closes {@link #out}:
 * then the program ends it, and so does the reading.
 */
public final class Pipe implements Closeable {
    public final InputStream in;
    public final OutputStream out;

    public Pipe(String name) throws IOException {
        in = new FileInputStream("\\\\.\\pipe\\" + name + "-in");
        try {
            out = new FileOutputStream("\\\\.\\pipe\\" + name + "-out");
        } catch (IOException | RuntimeException error) {
            in.close();
            throw error;
        }
    }

    /** For two files that do the same on other systems. */
    public Pipe(InputStream in, OutputStream out) {
        this.in = in;
        this.out = out;
    }

    /** Only for the thread that reads. This order ends a write that both sides are stuck in. */
    @Override
    public void close() throws IOException {
        try {
            in.close();
        } finally {
            out.close();
        }
    }
}
