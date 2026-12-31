import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;

/**
 * Says which pipe its agent opens first. Then, for each line it gets, says {@code SAY} to each address
 * it is given, several at once, and what comes back until the end.
 */
public class Connect {
    public static void main(String[] args) throws Exception {
        System.out.println("result:" + System.getProperty("modrinth.sandboxagent.relay.pipe"));
        while (System.in.read() != -1) {
            askAll(args);
        }
    }

    private static void askAll(String[] args) throws InterruptedException {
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
            socket.getOutputStream().write(System.getenv("SAY").getBytes());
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
