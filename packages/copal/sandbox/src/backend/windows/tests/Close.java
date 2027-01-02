import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.nio.ByteBuffer;
import java.nio.channels.DatagramChannel;
import java.nio.channels.ServerSocketChannel;

/** Closes sockets that another thread waits on, for each way to have one. */
public class Close {
    interface Waits { void run() throws Exception; }

    public static void main(String[] args) throws Exception {
        String way = args[0];
        int times = Integer.parseInt(args[1]);
        InetAddress here = InetAddress.getByName("127.0.0.1");
        for (int i = 0; i < times; i++) {
            AutoCloseable socket;
            Waits waits;
            switch (way) {
                case "server-channel": {
                    ServerSocketChannel it = ServerSocketChannel.open().bind(new InetSocketAddress(here, 0));
                    socket = it; waits = it::accept; break;
                }
                case "udp-channel": {
                    DatagramChannel it = DatagramChannel.open().bind(new InetSocketAddress(here, 0));
                    socket = it; waits = () -> it.receive(ByteBuffer.allocate(9)); break;
                }
                case "server-socket": {
                    ServerSocket it = new ServerSocket(0, 9, here);
                    socket = it; waits = it::accept; break;
                }
                default: {
                    DatagramSocket it = new DatagramSocket(0, here);
                    socket = it; waits = () -> it.receive(new DatagramPacket(new byte[9], 9)); break;
                }
            }
            Thread thread = new Thread(() -> { try { waits.run(); } catch (Exception e) { } });
            thread.start();
            if (i % 2 == 0) { Thread.sleep(1); }
            socket.close();
            thread.join(2000);
        }
        System.out.println("result:done " + way);
    }
}
