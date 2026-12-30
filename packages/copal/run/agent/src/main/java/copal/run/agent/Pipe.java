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
 * <p>Closing {@link #in} waits for as long as another thread reads from it. So the thread that reads
 * closes it, and any other closes {@link #out}: then the program ends it, and so does the reading.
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

    /** Only for the thread that reads. */
    @Override
    public void close() throws IOException {
        try {
            out.close();
        } finally {
            in.close();
        }
    }
}
