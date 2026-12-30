import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;

/**
 * Says which pipe its agent opens first, and waits for a line. Then says "hello" to each address it is
 * given, several at once, and what comes back until the end.
 */
public class Connect {
    public static void main(String[] args) throws Exception {
        System.out.println("result:" + System.getProperty("modrinth.sandboxagent.relay.pipe"));
        System.in.read();
        String[] answers = new String[args.length];
        Thread[] threads = new Thread[args.length];
        for (int i = 0; i < args.length; i++) {
            int at = i;
            threads[i] = new Thread(() -> answers[at] = ask(args[at]));
            threads[i].start();
        }
        for (int i = 0; i < args.length; i++) {
            threads[i].join();
            System.out.println("result:" + answers[i]);
        }
    }

    private static String ask(String address) {
        String[] parts = address.split(":");
        try (Socket socket = new Socket(parts[0], Integer.parseInt(parts[1]))) {
            socket.getOutputStream().write("hello".getBytes());
            socket.shutdownOutput();
            StringBuilder answer = new StringBuilder();
            InputStream in = new BufferedInputStream(socket.getInputStream());
            for (int next = in.read(); next != -1; next = in.read()) {
                answer.append((char) next);
            }
            return answer.toString();
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }
}
