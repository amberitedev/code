import java.io.BufferedInputStream;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.lang.management.ManagementFactory;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.channels.DatagramChannel;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;
import java.util.ArrayList;
import java.util.List;

/**
 * Says which pipe its agent opens first. Then, for each line it gets, says {@code SAY} to each address
 * it is given, several at once, and what comes back until the end. The addresses are those of the line,
 * or its arguments when that is empty. {@code itself} is a server of its own, {@code udp/} uses UDP, and
 * {@code again/} asks from a second Java with the same options.
 */
public class Connect {
    private static final int TIMEOUT_MILLIS = 5000;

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
        if (address.equals("udp/itself")) {
            return talkToItself();
        }
        if (address.startsWith("udp/")) {
            return talkWithoutTcp(address.substring(4));
        }
        if (address.startsWith("again/")) {
            return askAgain(address.substring(6));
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

    private static String talkToItself() {
        try (DatagramSocket server = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"))) {
            new Thread(() -> {
                DatagramPacket packet = new DatagramPacket(new byte[100], 100);
                try {
                    while (true) {
                        server.receive(packet);
                        server.send(packet);
                    }
                } catch (IOException e) {
                    // Closed, when all is said
                }
            }).start();
            return talkWithoutTcp("127.0.0.1:" + server.getLocalPort());
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }

    /** What each way to use UDP hears, or only the error when it is the same for all. */
    private static String talkWithoutTcp(String address) {
        String[] parts = address.split(":");
        InetSocketAddress to = new InetSocketAddress(parts[0], Integer.parseInt(parts[1]));
        byte[] hello = System.getenv("SAY").getBytes();
        StringBuilder heard = new StringBuilder();
        try {
            // Connecting first, which has to ask again when the last answer is old
            for (boolean isConnected : new boolean[] {true, false}) {
                try (DatagramSocket socket = new DatagramSocket()) {
                    socket.setSoTimeout(TIMEOUT_MILLIS);
                    if (isConnected) {
                        socket.connect(to);
                    }
                    socket.send(new DatagramPacket(hello, hello.length, to));
                    DatagramPacket answer = new DatagramPacket(new byte[100], 100);
                    socket.receive(answer);
                    heard.append(new String(answer.getData(), 0, answer.getLength()));
                    heard.append(to.equals(answer.getSocketAddress()) ? " " : " from " + answer.getSocketAddress());
                }
            }
            return heard.append(talkOverChannel(to, hello)).toString();
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }

    private static String talkOverChannel(InetSocketAddress to, byte[] hello) throws IOException {
        try (DatagramChannel channel = DatagramChannel.open(); Selector selector = Selector.open()) {
            channel.configureBlocking(false);
            channel.register(selector, SelectionKey.OP_READ);
            channel.send(ByteBuffer.wrap(hello), to);
            selector.select(TIMEOUT_MILLIS);
            ByteBuffer answer = ByteBuffer.allocate(100);
            String from = to.equals(channel.receive(answer)) ? "" : "from another ";
            return from + new String(answer.array(), 0, answer.position());
        }
    }

    private static String askAgain(String address) {
        List<String> command = new ArrayList<>();
        command.add(System.getProperty("java.home") + "/bin/java.exe");
        command.addAll(ManagementFactory.getRuntimeMXBean().getInputArguments());
        command.add(System.getenv("PROGRAM"));
        try {
            Process again = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.INHERIT).start();
            BufferedReader said = new BufferedReader(new InputStreamReader(again.getInputStream()));
            again.getOutputStream().write((address + "\n").getBytes());
            again.getOutputStream().close();
            said.readLine();
            return said.readLine().substring("result:".length());
        } catch (IOException e) {
            return e.toString();
        }
    }

    private static String connectLikeMinecraft(String address) {
        String[] parts = address.split(":");
        try (SocketChannel channel = SocketChannel.open(); Selector selector = Selector.open()) {
            InetSocketAddress to = new InetSocketAddress(parts[0], Integer.parseInt(parts[1]));
            channel.configureBlocking(false);
            channel.connect(to);
            channel.register(selector, SelectionKey.OP_CONNECT);
            selector.select(TIMEOUT_MILLIS);
            return channel.finishConnect() && to.equals(channel.getRemoteAddress()) ? "connected" : "not yet";
        } catch (IOException e) {
            return e.getClass().getSimpleName();
        }
    }
}
