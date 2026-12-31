import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;

/**
 * Says which pipe its agent opens first. Then, for each line it gets, says {@code SAY} to each address
 * it is given, several at once, and what comes back until the end. The addresses are those of the line,
 * or its arguments when that is empty. {@code itself} is a server of its own.
 */
public class Connect {
    public static void main(String[] args) throws Exception {
        System.out.println("result:" + System.getProperty("modrinth.sandboxagent.relay.pipe"));
        BufferedReader lines = new BufferedReader(new InputStreamReader(System.in));
        for (String line = lines.readLine(); line != null; line = lines.readLine()) {
            askAll(line.isEmpty() ? args : line.split(" "));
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
        if (address.equals("itself")) {
            return askItself();
        }
        if (address.startsWith("nio/")) {
            return connectLikeMinecraft(address.substring(4));
        }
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

    private static String askItself() {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            try (Socket socket = new Socket("127.0.0.1", server.getLocalPort()); Socket other = server.accept()) {
                other.getOutputStream().write('!');
                return "itself" + (char) socket.getInputStream().read();
            }
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }

    private static String connectLikeMinecraft(String address) {
        String[] parts = address.split(":");
        try (SocketChannel channel = SocketChannel.open(); Selector selector = Selector.open()) {
            InetSocketAddress to = new InetSocketAddress(parts[0], Integer.parseInt(parts[1]));
            channel.configureBlocking(false);
            channel.connect(to);
            channel.register(selector, SelectionKey.OP_CONNECT);
            selector.select(5000);
            return channel.finishConnect() && to.equals(channel.getRemoteAddress()) ? "connected" : "not yet";
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }
}
