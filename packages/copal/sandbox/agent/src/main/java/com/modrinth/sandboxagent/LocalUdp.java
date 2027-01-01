package com.modrinth.sandboxagent;

import copal.run.agent.Pipe;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetSocketAddress;
import java.net.SocketAddress;
import java.security.GeneralSecurityException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.UnaryOperator;

/**
 * Does what {@link Localhost} does for UDP, such as for voice chat. Each program outside of the sandbox
 * gets a {@link StandIn} inside. Java sends to that one, and hears that the answers are from the program.
 */
public final class LocalUdp {
    private static final int LARGEST = 65535;
    private static final int RECEIVE_BUFFER = 1 << 20;
    private static final long ASK_AGAIN_NANOS = 1_000_000_000L;
    private static final int ANSWER_MILLIS = 2000;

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
                    return wayTo((InetSocketAddress) it, false);
                }
                DatagramPacket packet = (DatagramPacket) it;
                InetSocketAddress asked = (InetSocketAddress) packet.getSocketAddress();
                InetSocketAddress to = wayTo(asked, false);
                return to == asked ? packet : new DatagramPacket(packet.getData(), packet.getOffset(),
                        packet.getLength(), to.getAddress(), to.getPort());
            } catch (Throwable e) {
                return it;
            }
        }
    }

    /** Gives the address that Java connects to instead. */
    public static final class ToConnect implements UnaryOperator<Object> {
        @Override
        public Object apply(Object it) {
            try {
                return wayTo((InetSocketAddress) it, true);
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

    private static InetSocketAddress wayTo(InetSocketAddress asked, boolean isForGood) {
        if (!Localhost.isForHelper(asked) || Thread.currentThread() instanceof Ours) {
            return asked;
        }
        InetSocketAddress to = WAYS.computeIfAbsent(asked, Way::new).to(isForGood);
        return to == null ? asked : to;
    }

    /**
     * Where the packets to one address go. A program can start or end at any time, so it asks again while
     * it is used, without holding up the packets.
     */
    private static final class Way {
        /** The helper did not answer this one in time, so nobody waits for it until it does. */
        private static volatile Future<?> stuck;

        private final InetSocketAddress asked;
        private FutureTask<?> question;
        private volatile long askAt;
        private volatile boolean isKnown;
        /** Null for the address itself. */
        private volatile InetSocketAddress to;
        /** Kept for good, because Java can have connected to it. */
        private InetSocketAddress standIn;

        Way(InetSocketAddress asked) {
            this.asked = asked;
        }

        /** @param isForGood Java keeps to this answer, so it may not be an old one. */
        InetSocketAddress to(boolean isForGood) {
            Future<?> newest = ask(isForGood);
            Future<?> late = stuck;
            if ((isForGood || !isKnown) && (late == null || late.isDone())) {
                try {
                    newest.get(ANSWER_MILLIS, TimeUnit.MILLISECONDS);
                } catch (TimeoutException e) {
                    stuck = newest;
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                } catch (ExecutionException e) {
                    // What it knows can still be right
                }
            }
            return to;
        }

        private synchronized Future<?> ask(boolean isForGood) {
            if (question == null || question.isDone() && (isForGood || System.nanoTime() - askAt >= 0)) {
                FutureTask<?> next = new FutureTask<>(this::answer, null);
                new Ours(next).start();
                // Only now, as one that could not start never ends
                question = next;
            }
            return question;
        }

        private void answer() {
            try {
                InetSocketAddress answer = Localhost.ask(asked, Localhost.UDP, pipe -> {
                    // Each socket that sends to the stand-in gets a pipe of its own
                    pipe.close();
                    if (standIn == null) {
                        standIn = new StandIn(asked).open();
                    }
                    return standIn;
                });
                // Two addresses that differ only in the network card are equal too
                boolean isItself = answer.equals(asked);
                if (!isItself) {
                    PROGRAMS.put(answer, asked);
                }
                to = isItself ? null : answer;
            } catch (ConnectException nobodyListens) {
                to = null;
            } catch (IOException | GeneralSecurityException e) {
                // What it knows can still be right
            } finally {
                askAt = System.nanoTime() + ASK_AGAIN_NANOS;
                isKnown = true;
            }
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

        InetSocketAddress open() throws IOException {
            // The others wait in it while one gets its pipe
            socket.setReceiveBufferSize(RECEIVE_BUFFER);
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

        /** Null when Java sends there itself by now. */
        private OutputStream pipeOf(SocketAddress sender) throws IOException, GeneralSecurityException {
            OutputStream known = pipes.get(sender);
            if (known != null) {
                return known;
            }
            Localhost.ask(program, Localhost.UDP, pipe -> {
                pipes.put(sender, pipe.out);
                new Ours(() -> answer(sender, pipe)).start();
                return null;
            });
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
