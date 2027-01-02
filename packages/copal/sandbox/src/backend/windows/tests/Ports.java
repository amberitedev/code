import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketAddress;
import java.net.StandardSocketOptions;
import java.nio.ByteBuffer;
import java.nio.channels.DatagramChannel;
import java.nio.channels.NetworkChannel;
import java.nio.channels.SelectableChannel;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.util.ArrayList;
import java.util.List;

/**
 * For each line {@code open <tcp|udp> <address> <port> <plain|reuse>} says {@code ok} or why not, and from then on its
 * {@code NAME} to everybody who comes there. {@code ask <tcp|udp> <address> <port>} says who answers.
 */
public class Ports {
    private static final int TIMEOUT_MILLIS = 1000;
    private static final List<NetworkChannel> OPEN = new ArrayList<>();

    public static void main(String[] args) throws Exception {
        System.out.println("result:ready");
        BufferedReader lines = new BufferedReader(new InputStreamReader(System.in));
        for (String line = lines.readLine(); line != null; line = lines.readLine()) {
            String said;
            try {
                said = act(line.split(" "));
            } catch (Exception e) {
                said = e.getClass().getSimpleName() + ": " + e.getMessage();
            }
            System.out.println("result:" + said);
        }
    }

    private static String act(String[] line) throws Exception {
        if (line[0].equals("close")) {
            for (NetworkChannel channel : OPEN) {
                channel.close();
            }
            OPEN.clear();
            return "ok";
        }
        InetAddress address = InetAddress.getByName(line[2]);
        InetSocketAddress at = new InetSocketAddress(address, Integer.parseInt(line[3]));
        boolean isTcp = line[1].equals("tcp");
        if (line[0].equals("ask")) {
            return isTcp ? askTcp(at) : askUdp(at);
        }
        // As Netty does it for Minecraft
        NetworkChannel channel = isTcp ? ServerSocketChannel.open() : DatagramChannel.open();
        try {
            if (line[4].equals("reuse")) {
                channel.setOption(StandardSocketOptions.SO_REUSEADDR, true);
            }
            channel.bind(at);
            ((SelectableChannel) channel).configureBlocking(false);
        } catch (Exception e) {
            channel.close();
            throw e;
        }
        OPEN.add(channel);
        Thread thread = new Thread(() -> answer(channel));
        thread.setDaemon(true);
        thread.start();
        return "ok";
    }

    private static void answer(NetworkChannel channel) {
        byte[] name = System.getenv("NAME").getBytes();
        try {
            while (true) {
                if (channel instanceof ServerSocketChannel) {
                    try (SocketChannel player = ((ServerSocketChannel) channel).accept()) {
                        if (player != null) {
                            player.write(ByteBuffer.wrap(name));
                        }
                    }
                } else {
                    DatagramChannel udp = (DatagramChannel) channel;
                    SocketAddress player = udp.receive(ByteBuffer.allocate(100));
                    if (player != null) {
                        udp.send(ByteBuffer.wrap(name), player);
                    }
                }
                Thread.sleep(5);
            }
        } catch (Exception e) {
            // Closed
        }
    }

    private static String askTcp(InetSocketAddress at) throws Exception {
        try (Socket socket = new Socket()) {
            socket.connect(at, TIMEOUT_MILLIS);
            socket.setSoTimeout(TIMEOUT_MILLIS);
            byte[] answer = new byte[100];
            return new String(answer, 0, Math.max(0, socket.getInputStream().read(answer)));
        }
    }

    private static String askUdp(InetSocketAddress at) throws Exception {
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setSoTimeout(TIMEOUT_MILLIS);
            socket.send(new DatagramPacket(new byte[] {1}, 1, at));
            DatagramPacket answer = new DatagramPacket(new byte[100], 100);
            socket.receive(answer);
            return new String(answer.getData(), 0, answer.getLength());
        }
    }
}
