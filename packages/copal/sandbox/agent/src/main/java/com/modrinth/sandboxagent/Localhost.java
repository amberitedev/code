package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.ConnectException;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.util.concurrent.ThreadLocalRandom;
import java.util.function.UnaryOperator;

/**
 * Asks our helper outside of the sandbox about each connection to this computer, which Windows does not
 * let through. {@code localhost.rs} is the other end, and decides.
 *
 * <p>Java calls this for every connection it makes, so whatever goes wrong here leaves that as it was.
 */
public final class Localhost implements UnaryOperator<Object> {
    static final String PIPE = "modrinth.sandboxagent.localhost.pipe";
    private static final String TOKEN = "modrinth.sandboxagent.localhost.token";

    /** The helper's first start can take seconds, while Windows checks it for viruses. */
    private static final int ATTEMPTS = 40;
    private static final int ACCEPT_MILLIS = 10_000;

    static final byte TCP = 6;
    static final byte UDP = 17;

    private static final int REFUSED = 0;
    private static final int CONNECT_YOURSELF = 1;
    private static final int CARRIED = 2;

    private static final LauncherPipes PIPES =
            new LauncherPipes(System.getProperty(PIPE), System.getProperty(TOKEN));
    /** Nobody starts the helper again. */
    private static volatile boolean isGone;

    interface Carrier {
        /** The pipe is open to the program from here on. Gives the address that stands for it. */
        InetSocketAddress carry(Pipe pipe) throws IOException;
    }

    /** Gives the address that Java connects to instead. */
    @Override
    public Object apply(Object address) {
        if (!(address instanceof InetSocketAddress)) {
            return address;
        }
        InetSocketAddress asked = (InetSocketAddress) address;
        if (!isForHelper(asked) || Relay.listensAt(asked)) {
            return address;
        }
        try {
            return ask(asked, TCP, Localhost::pass);
        } catch (ConnectException refused) {
            throw Localhost.<RuntimeException>unchecked(refused);
        } catch (Throwable e) {
            System.err.println("The sandbox could not ask for " + address + ": " + e);
            return address;
        }
    }

    static boolean isForHelper(InetSocketAddress address) {
        return !isGone && !address.isUnresolved() && canBeThisComputer(address.getAddress());
    }

    /** No address of the internet, so those never wait for us. */
    private static boolean canBeThisComputer(InetAddress address) {
        return address.isLoopbackAddress()
                || address.isSiteLocalAddress()
                || address.isLinkLocalAddress()
                || address instanceof Inet6Address && (address.getAddress()[0] & 0xfe) == 0xfc;
    }

    static InetSocketAddress ask(InetSocketAddress asked, byte protocol, Carrier carrier)
            throws IOException, GeneralSecurityException {
        Pipe pipe = open();
        boolean isCarried = false;
        try {
            DataOutputStream out = new DataOutputStream(pipe.out);
            DataInputStream in = new DataInputStream(pipe.in);
            byte[] ip = asked.getAddress().getAddress();
            byte[] question = new byte[ip.length + 4];
            question[0] = protocol;
            question[1] = (byte) ip.length;
            System.arraycopy(ip, 0, question, 2, ip.length);
            question[ip.length + 2] = (byte) (asked.getPort() >> 8);
            question[ip.length + 3] = (byte) asked.getPort();
            out.write(question);
            switch (in.readUnsignedByte()) {
                case REFUSED:
                    throw new ConnectException("Connection refused: connect");
                case CONNECT_YOURSELF:
                    byte[] other = new byte[in.readUnsignedByte()];
                    in.readFully(other);
                    InetAddress address = InetAddress.getByAddress(other);
                    // Keeps the network card that a link-local address belongs to
                    return address.equals(asked.getAddress()) ? asked : new InetSocketAddress(address, asked.getPort());
                case CARRIED:
                    InetSocketAddress here = carrier.carry(pipe);
                    isCarried = true;
                    return here;
                default:
                    throw new IOException("an answer we do not know");
            }
        } finally {
            if (!isCarried) {
                pipe.close();
            }
        }
    }

    private static Pipe open() throws IOException, GeneralSecurityException {
        synchronized (PIPES) {
            if (isGone) {
                throw new IOException("the helper has ended");
            }
            try {
                return PIPES.open(ATTEMPTS);
            } catch (IOException | GeneralSecurityException e) {
                // Not when somebody only stopped this thread
                isGone = !Thread.currentThread().isInterrupted();
                throw e;
            }
        }
    }

    /**
     * Listens for this one connection, and passes it on. Another sandbox can connect here too, so the
     * address is one that it can't guess in time.
     */
    private static InetSocketAddress pass(Pipe pipe) throws IOException {
        ServerSocket listener = new ServerSocket(0, 1, randomAddress());
        listener.setSoTimeout(ACCEPT_MILLIS);
        Relay.thread(() -> {
            try (Pipe closed = pipe; ServerSocket once = listener; Socket socket = once.accept()) {
                once.close();
                Relay.passOn(socket, pipe);
            } catch (IOException e) {
                // One of both is gone, or Java gave up on connecting
            }
        });
        return (InetSocketAddress) listener.getLocalSocketAddress();
    }

    static InetAddress randomAddress() throws IOException {
        ThreadLocalRandom random = ThreadLocalRandom.current();
        byte[] ip = {127, (byte) random.nextInt(1, 255), (byte) random.nextInt(1, 255), (byte) random.nextInt(1, 255)};
        return InetAddress.getByAddress(ip);
    }

    /** What Java's own code throws here is checked, which our interface can't say. */
    @SuppressWarnings("unchecked")
    private static <T extends Throwable> T unchecked(Throwable e) throws T {
        throw (T) e;
    }
}
