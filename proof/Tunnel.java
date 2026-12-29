import java.io.*; import java.lang.instrument.Instrumentation; import java.net.*; import java.nio.charset.StandardCharsets;
/** Only for proving: dials out to the program for each player, and goes on to Minecraft from an address made up for them. */
public class Tunnel {
    static final InetAddress HERE = here();
    static InetAddress here() { try { return InetAddress.getByAddress(new byte[] {127, 0, 0, 1}); } catch (IOException e) { throw new Error(e); } }
    static void thread(String n, Run r) { Thread t = new Thread(() -> { try { r.run(); } catch (Throwable e) { System.out.println("TUNNEL " + n + " " + e); } }, n); t.setDaemon(true); t.start(); }
    interface Run { void run() throws Exception; }
    static void pump(Socket a, Socket b) throws IOException { byte[] x = new byte[65536]; try { InputStream i = a.getInputStream(); OutputStream o = b.getOutputStream(); for (int n; (n = i.read(x)) >= 0; ) o.write(x, 0, n); b.shutdownOutput(); } catch (IOException e) { a.close(); b.close(); } }
    public static void premain(String port, Instrumentation in) { thread("control", () -> { if (port.startsWith("pipe:")) pipes(port.substring(5)); else control(Integer.parseInt(port)); }); }
    public static void main(String[] a) throws Exception { own(); if (a[0].startsWith("pipe:")) pipes(a[0].substring(5)); else control(Integer.parseInt(a[0])); }
    /** What this process may do with itself: no program outside takes part. */
    static void own() throws Exception {
        try (ServerSocket s = new ServerSocket(0, 50, HERE); Socket c = new Socket()) {
            c.bind(new InetSocketAddress("127.77.1.2", 0)); c.connect(s.getLocalSocketAddress(), 3000); try (Socket got = s.accept()) { System.out.println("OWN tcp seen as " + got.getInetAddress().getHostAddress()); }
        } catch (IOException e) { System.out.println("OWN tcp " + e); }
        try (DatagramSocket s = new DatagramSocket(new InetSocketAddress(HERE, 0)); DatagramSocket c = new DatagramSocket(new InetSocketAddress("127.77.1.2", 0))) {
            c.send(new DatagramPacket(new byte[4], 4, s.getLocalSocketAddress())); s.setSoTimeout(3000); DatagramPacket p = new DatagramPacket(new byte[9], 9); s.receive(p); System.out.println("OWN udp seen as " + p.getAddress().getHostAddress());
        } catch (IOException e) { System.out.println("OWN udp " + e); }
    }
    static void copy(InputStream i, OutputStream o) throws IOException { byte[] x = new byte[65536]; for (int n; (n = i.read(x)) >= 0; ) o.write(x, 0, n); }
    /** The same through named pipes: two for each player, as Java can only do one thing at a time with one. */
    static void pipes(String name) throws Exception {
        String base = "\\\\.\\pipe\\" + name;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(base + "-control"), StandardCharsets.UTF_8))) {
            System.out.println("OUT connected to the pipe");
            for (String l; (l = r.readLine()) != null; ) { String[] p = l.split(" ");
                if (p[0].equals("tcp")) thread("player", () -> {
                    FileInputStream in = new FileInputStream(base + "-" + p[1] + "-in"); FileOutputStream out = new FileOutputStream(base + "-" + p[1] + "-out"); Socket game = new Socket(); game.setTcpNoDelay(true); game.bind(new InetSocketAddress(p[2], 0)); game.connect(new InetSocketAddress(HERE, Integer.parseInt(p[3])), 5000);
                    thread("up", () -> { try { copy(in, game.getOutputStream()); } finally { game.close(); in.close(); } }); try { copy(game.getInputStream(), out); } catch (IOException e) { } finally { out.close(); } });
            }
        } catch (IOException e) { System.out.println("OUT pipe " + e); }
    }
    static void control(int port) throws Exception {
        try (Socket c = new Socket()) {
            c.connect(new InetSocketAddress(HERE, port), 5000); System.out.println("OUT connected"); BufferedReader r = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8));
            for (String l; (l = r.readLine()) != null; ) { String[] p = l.split(" ");
                if (p[0].equals("tcp")) thread("player", () -> {
                    Socket out = new Socket(), game = new Socket(); out.setTcpNoDelay(true); game.setTcpNoDelay(true); out.connect(new InetSocketAddress(HERE, port), 5000); out.getOutputStream().write((p[1] + "\n").getBytes(StandardCharsets.UTF_8));
                    game.bind(new InetSocketAddress(p[2], 0)); game.connect(new InetSocketAddress(HERE, Integer.parseInt(p[3])), 5000); thread("up", () -> pump(out, game)); pump(game, out); });
                if (p[0].equals("udp")) thread("voice", () -> { DatagramSocket out = new DatagramSocket(new InetSocketAddress(HERE, 0)), game = new DatagramSocket(new InetSocketAddress(p[2], 0));
                    InetSocketAddress program = new InetSocketAddress(HERE, Integer.parseInt(p[1])), mod = new InetSocketAddress(HERE, Integer.parseInt(p[3])); out.send(new DatagramPacket(new byte[] {'!'}, 1, program));
                    thread("voice up", () -> { DatagramPacket d = new DatagramPacket(new byte[65535], 65535); while (true) { d.setLength(65535); out.receive(d); game.send(new DatagramPacket(d.getData(), d.getLength(), mod)); } });
                    DatagramPacket d = new DatagramPacket(new byte[65535], 65535); while (true) { d.setLength(65535); game.receive(d); out.send(new DatagramPacket(d.getData(), d.getLength(), program)); } });
            }
        } catch (IOException e) { System.out.println("OUT " + e); }
    }
}
