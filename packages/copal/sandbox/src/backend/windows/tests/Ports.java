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
 * {@code switch <tcp|udp> <port>} has the port everywhere, then only at 127.0.0.2, then not at all, and so on until
 * {@code close}. {@code start <millis>} takes that long, as a server does before it listens.
 */
public class Ports {
    private static final int TIMEOUT_MILLIS = 1000;
    private static final long SWITCH_MILLIS = 20;
    private static final List<NetworkChannel> OPEN = new ArrayList<>();
    private static Thread switching;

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
            if (switching != null) {
                switching.interrupt();
                switching.join();
                switching = null;
            }
            return "ok";
        }
        if (line[0].equals("start")) {
            Thread.sleep(Integer.parseInt(line[1]));
            return "ok";
        }
        if (line[0].equals("switch")) {
            boolean isTcp = line[1].equals("tcp");
            int port = Integer.parseInt(line[2]);
            switching = new Thread(() -> keepSwitching(isTcp, port));
            switching.setDaemon(true);
            switching.start();
            return "ok";
        }
        InetAddress address = InetAddress.getByName(line[2]);
        InetSocketAddress at = new InetSocketAddress(address, Integer.parseInt(line[3]));
        boolean isTcp = line[1].equals("tcp");
        if (line[0].equals("ask")) {
            return isTcp ? askTcp(at) : askUdp(at);
        }
        NetworkChannel channel = open(isTcp, at, line[4].equals("reuse"));
        OPEN.add(channel);
        Thread thread = new Thread(() -> answer(channel));
        thread.setDaemon(true);
        thread.start();
        return "ok";
    }

    /** As Netty does it for Minecraft. */
    private static NetworkChannel open(boolean isTcp, InetSocketAddress at, boolean isShared) throws Exception {
        NetworkChannel channel = isTcp ? ServerSocketChannel.open() : DatagramChannel.open();
        try {
            if (isShared) {
                channel.setOption(StandardSocketOptions.SO_REUSEADDR, true);
            }
            channel.bind(at);
            ((SelectableChannel) channel).configureBlocking(false);
        } catch (Exception e) {
            channel.close();
            throw e;
        }
        return channel;
    }

    private static void keepSwitching(boolean isTcp, int port) {
        while (!Thread.currentThread().isInterrupted()) {
            for (String address : new String[] {"0.0.0.0", "127.0.0.2"}) {
                try (NetworkChannel channel = open(isTcp, new InetSocketAddress(address, port), false)) {
                    Thread.sleep(SWITCH_MILLIS);
                    answerOne(channel);
                } catch (InterruptedException e) {
                    return;
                } catch (Exception e) {
                    // Somebody else has it
                }
            }
            try {
                Thread.sleep(SWITCH_MILLIS);
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private static void answer(NetworkChannel channel) {
        try {
            while (true) {
                answerOne(channel);
                Thread.sleep(5);
            }
        } catch (Exception e) {
            // Closed
        }
    }

    /** If somebody is there. */
    private static void answerOne(NetworkChannel channel) throws Exception {
        byte[] name = System.getenv("NAME").getBytes();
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
