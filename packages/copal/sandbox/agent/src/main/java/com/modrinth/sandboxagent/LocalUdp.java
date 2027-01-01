package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.security.GeneralSecurityException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.UnaryOperator;

/**
 * Does what {@link Localhost} does for UDP, such as for voice chat. Each program outside of the sandbox
 * gets a {@link StandIn} inside. Java sends to that one, and hears that the answers are from the program.
 */
public final class LocalUdp {
    private static final int LARGEST = 65535;
    /** A program can start later, and then the answer is another one. */
    private static final long ASK_AGAIN_NANOS = 1_000_000_000L;

    private static final Map<InetSocketAddress, Way> WAYS = new ConcurrentHashMap<>();
    /** What an address inside of the sandbox stands for. */
    private static final Map<SocketAddress, InetSocketAddress> PROGRAMS = new ConcurrentHashMap<>();

    private LocalUdp() {}

    /** Gives the address, or the packet, that Java sends to instead. */
    public static final class To implements UnaryOperator<Object> {
        @Override
        public Object apply(Object it) {
            try {
                if (it instanceof InetSocketAddress) {
                    return wayTo((InetSocketAddress) it);
                }
                DatagramPacket packet = (DatagramPacket) it;
                InetSocketAddress asked = (InetSocketAddress) packet.getSocketAddress();
                InetSocketAddress to = wayTo(asked);
                return to == asked ? packet : new DatagramPacket(packet.getData(), packet.getOffset(),
                        packet.getLength(), to.getAddress(), to.getPort());
            } catch (Throwable e) {
                return it;
            }
        }
    }

    /** Gives the address that Java hears a packet is from, or changes that of the packet. */
    public static final class From implements UnaryOperator<Object> {
        @Override
        public Object apply(Object it) {
            if (it instanceof DatagramPacket) {
                DatagramPacket packet = (DatagramPacket) it;
                InetSocketAddress program = PROGRAMS.get(packet.getSocketAddress());
                if (program != null) {
                    packet.setSocketAddress(program);
                }
                return packet;
            }
            InetSocketAddress program = it == null ? null : PROGRAMS.get(it);
            return program == null ? it : program;
        }
    }

    private static InetSocketAddress wayTo(InetSocketAddress asked) {
        if (!Localhost.isForHelper(asked) || Thread.currentThread() instanceof Ours) {
            return asked;
        }
        Way known = WAYS.get(asked);
        if (known == null || known.isOld()) {
            known = WAYS.compute(asked, (address, way) -> way == null || way.isOld() ? ask(address) : way);
        }
        return known.to == null ? asked : known.to;
    }

    private static Way ask(InetSocketAddress asked) {
        try {
            boolean[] isCarried = {false};
            InetSocketAddress to = Localhost.ask(asked, Localhost.UDP, pipe -> {
                // Each socket that sends to the stand-in gets a pipe of its own
                pipe.close();
                isCarried[0] = true;
                return new StandIn(asked).open();
            });
            if (!to.equals(asked)) {
                PROGRAMS.put(to, asked);
            }
            return new Way(to, isCarried[0]);
        } catch (IOException | GeneralSecurityException e) {
            return new Way(null, false);
        }
    }

    private static final class Way {
        final InetSocketAddress to;
        private final boolean stays;
        private final long since = System.nanoTime();

        Way(InetSocketAddress to, boolean stays) {
            this.to = to;
            this.stays = stays;
        }

        boolean isOld() {
            return !stays && System.nanoTime() - since > ASK_AGAIN_NANOS;
        }
    }

    /** What these send stays as it is. */
    private static final class Ours extends Thread {
        Ours(Runnable run) {
            super(run, "Sandbox relay");
            setDaemon(true);
        }
    }

    /** Passes on the packets to one program, and its answers to the socket that each is for. */
    private static final class StandIn {
        private final InetSocketAddress program;
        private final DatagramSocket socket = new DatagramSocket(0, Localhost.randomAddress());
        private final Map<SocketAddress, OutputStream> pipes = new ConcurrentHashMap<>();

        StandIn(InetSocketAddress program) throws IOException {
            this.program = program;
        }

        InetSocketAddress open() {
            new Ours(this::passOn).start();
            return (InetSocketAddress) socket.getLocalSocketAddress();
        }

        private void passOn() {
            byte[] bytes = new byte[2 + LARGEST];
            while (true) {
                try {
                    DatagramPacket packet = new DatagramPacket(bytes, 2, LARGEST);
                    socket.receive(packet);
                    OutputStream out = pipeOf(packet.getSocketAddress());
                    if (out != null) {
                        bytes[0] = (byte) (packet.getLength() >> 8);
                        bytes[1] = (byte) packet.getLength();
                        out.write(bytes, 0, 2 + packet.getLength());
                    }
                } catch (IOException | GeneralSecurityException e) {
                    // This packet is lost, as any can be over UDP
                }
            }
        }

        /** Null when Java can send there itself by now. */
        private OutputStream pipeOf(SocketAddress sender) throws IOException, GeneralSecurityException {
            OutputStream known = pipes.get(sender);
            if (known != null) {
                return known;
            }
            InetSocketAddress itself = Localhost.ask(program, Localhost.UDP, pipe -> {
                pipes.put(sender, pipe.out);
                new Ours(() -> answer(sender, pipe)).start();
                return null;
            });
            if (itself != null) {
                WAYS.remove(program);
            }
            return pipes.get(sender);
        }

        private void answer(SocketAddress sender, Pipe pipe) {
            byte[] bytes = new byte[LARGEST];
            try (Pipe closed = pipe) {
                DataInputStream in = new DataInputStream(new BufferedInputStream(closed.in));
                while (true) {
                    int length = in.readUnsignedShort();
                    in.readFully(bytes, 0, length);
                    socket.send(new DatagramPacket(bytes, length, sender));
                }
            } catch (IOException e) {
                // The helper ends it when nothing came for a while. The next packet gets another one
            } finally {
                pipes.remove(sender, pipe.out);
            }
        }
    }
}
