import java.net.*;

public class Probe {
    public static void main(String[] a) throws Exception {
        DatagramSocket all = new DatagramSocket(25999);
        DatagramSocket player = new DatagramSocket(new InetSocketAddress("127.45.6.7", 0));
        player.send(new DatagramPacket(new byte[1], 1, new InetSocketAddress("127.0.0.2", 25999)));
        DatagramPacket p = new DatagramPacket(new byte[9], 9);
        all.setSoTimeout(5000);
        player.setSoTimeout(5000);
        all.receive(p);
        System.out.println("PROBE the server sees " + p.getSocketAddress());
        all.send(p);
        player.receive(p);
        System.out.println("PROBE its answer comes from " + p.getSocketAddress());
    }
}
