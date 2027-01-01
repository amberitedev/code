package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.LocalUdp;
import com.modrinth.sandboxagent.Localhost;
import com.modrinth.sandboxagent.transformer.MethodTransformer;
import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

import java.lang.instrument.Instrumentation;
import java.util.ListIterator;
import java.util.function.UnaryOperator;

/**
 * Lets {@link Localhost} and {@link LocalUdp} change where Java connects and sends to. This is as late as
 * it can be, so that a socket still says the address it was given.
 */
public class LocalhostTransformation {
    private static final String CHANNEL = "sun/nio/ch/SocketChannelImpl";
    private static final String SOCKET = "sun/nio/ch/NioSocketImpl";
    /** {@code Socket} up to Java 12. */
    private static final String OLD_SOCKET = "java/net/AbstractPlainSocketImpl";
    private static final String UDP_CHANNEL = "sun/nio/ch/DatagramChannelImpl";
    /** {@code DatagramSocket} up to Java 14. */
    private static final String OLD_UDP_SOCKET = "java/net/DualStackPlainDatagramSocketImpl";

    private static final String INET_SOCKET_ADDRESS = "java/net/InetSocketAddress";
    private static final String PACKET = "java/net/DatagramPacket";

    public static void register(TransformerMap transformerMap) {
        MethodTransformer tcp = (it, isStatic) -> changeWhatNetConnectGets(it, Localhost.class);
        transformerMap.registerMethod(CHANNEL, "connect", "(Ljava/net/SocketAddress;)Z", tcp);
        transformerMap.registerMethod(CHANNEL, "blockingConnect", "(Ljava/net/SocketAddress;J)V", tcp);
        transformerMap.registerMethod(SOCKET, "connect", "(Ljava/net/SocketAddress;I)V", tcp);
        transformerMap.registerMethod(OLD_SOCKET, "doConnect", "(Ljava/net/InetAddress;II)V",
                (it, isStatic) -> changeFirstArguments(it, Localhost.class));

        MethodTransformer udp = (it, isStatic) -> changeWhatNetConnectGets(it, LocalUdp.ToConnect.class);
        String channel = "Ljava/nio/channels/DatagramChannel;";
        transformerMap.registerMethod(UDP_CHANNEL, "connect", "(Ljava/net/SocketAddress;)" + channel, udp);
        transformerMap.registerMethod(UDP_CHANNEL, "connect", "(Ljava/net/SocketAddress;Z)" + channel, udp);
        transformerMap.registerMethod(UDP_CHANNEL, "send",
                "(Ljava/io/FileDescriptor;Ljava/nio/ByteBuffer;Ljava/net/InetSocketAddress;)I", (it, isStatic) -> {
                    it.add(new VarInsnNode(Opcodes.ALOAD, 3));
                    change(it, LocalUdp.To.class, INET_SOCKET_ADDRESS);
                    it.add(new VarInsnNode(Opcodes.ASTORE, 3));
                    return true;
                });
        // Java 8 has only the second one
        transformerMap.registerMethod(UDP_CHANNEL, "sourceSocketAddress", "()Ljava/net/InetSocketAddress;",
                (it, isStatic) -> beforeEachReturn(it, () -> change(it, LocalUdp.From.class, INET_SOCKET_ADDRESS)));
        transformerMap.registerMethod(UDP_CHANNEL, "receive", "(Ljava/nio/ByteBuffer;)Ljava/net/SocketAddress;",
                (it, isStatic) -> beforeEachReturn(it, () -> change(it, LocalUdp.From.class, "java/net/SocketAddress")));
        transformerMap.registerMethod(OLD_UDP_SOCKET, "connect0", "(Ljava/net/InetAddress;I)V",
                (it, isStatic) -> changeFirstArguments(it, LocalUdp.ToConnect.class));
        transformerMap.registerMethod(OLD_UDP_SOCKET, "send", "(Ljava/net/DatagramPacket;)V", (it, isStatic) -> {
            it.add(new VarInsnNode(Opcodes.ALOAD, 1));
            change(it, LocalUdp.To.class, PACKET);
            it.add(new VarInsnNode(Opcodes.ASTORE, 1));
            return true;
        });
        transformerMap.registerMethod(OLD_UDP_SOCKET, "receive0", "(Ljava/net/DatagramPacket;)V",
                (it, isStatic) -> beforeEachReturn(it, () -> {
                    it.add(new VarInsnNode(Opcodes.ALOAD, 1));
                    change(it, LocalUdp.From.class, PACKET);
                    it.add(new InsnNode(Opcodes.POP));
                }));
        // Returns the port as well
        transformerMap.registerMethod(OLD_UDP_SOCKET, "peekData", "(Ljava/net/DatagramPacket;)I",
                (it, isStatic) -> beforeEachReturn(it, () -> {
                    it.add(new InsnNode(Opcodes.POP));
                    it.add(new VarInsnNode(Opcodes.ALOAD, 1));
                    change(it, LocalUdp.From.class, PACKET);
                    it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, PACKET, "getPort", "()I"));
                }));
    }

    /** Java uses them itself, so they can be there before us. */
    public static void retransform(Instrumentation inst) {
        for (String name : new String[] {CHANNEL, SOCKET, OLD_SOCKET, UDP_CHANNEL, OLD_UDP_SOCKET}) {
            try {
                inst.retransformClasses(Class.forName(name.replace('/', '.'), false, null));
            } catch (ClassNotFoundException e) {
                // Not every Java has each
            } catch (Throwable t) {
                System.err.println("Unable to transform " + name);
                t.printStackTrace();
            }
        }
    }

    private static boolean changeWhatNetConnectGets(ListIterator<AbstractInsnNode> it, Class<?> handler) {
        while (it.hasNext()) {
            AbstractInsnNode next = it.next();
            if (!(next instanceof MethodInsnNode)) {
                continue;
            }
            MethodInsnNode call = (MethodInsnNode) next;
            if (!call.owner.equals("sun/nio/ch/Net") || !call.name.equals("connect")) {
                continue;
            }
            it.previous();
            if (call.desc.endsWith("Ljava/net/SocketAddress;)I")) {
                change(it, handler, "java/net/SocketAddress");
                return true;
            }
            if (call.desc.endsWith("Ljava/net/InetAddress;I)I")) {
                changeAddressAndPort(it, handler);
                return true;
            }
            return false;
        }
        return false;
    }

    private static boolean beforeEachReturn(ListIterator<AbstractInsnNode> it, Runnable add) {
        boolean isChanged = false;
        while (it.hasNext()) {
            int opcode = it.next().getOpcode();
            if (opcode == Opcodes.RETURN || opcode == Opcodes.ARETURN || opcode == Opcodes.IRETURN) {
                it.previous();
                add.run();
                it.next();
                isChanged = true;
            }
        }
        return isChanged;
    }

    /** For a method of an object that gets an address and then a port. */
    private static boolean changeFirstArguments(ListIterator<AbstractInsnNode> it, Class<?> handler) {
        it.add(new VarInsnNode(Opcodes.ALOAD, 1));
        it.add(new VarInsnNode(Opcodes.ILOAD, 2));
        changeAddressAndPort(it, handler);
        it.add(new VarInsnNode(Opcodes.ISTORE, 2));
        it.add(new VarInsnNode(Opcodes.ASTORE, 1));
        return true;
    }

    /** Changes the address and port on top of the stack. */
    private static void changeAddressAndPort(ListIterator<AbstractInsnNode> it, Class<?> handler) {
        it.add(new TypeInsnNode(Opcodes.NEW, INET_SOCKET_ADDRESS));
        // Twice below both: once to create it, once to keep it
        it.add(new InsnNode(Opcodes.DUP_X2));
        it.add(new InsnNode(Opcodes.DUP_X2));
        it.add(new InsnNode(Opcodes.POP));
        it.add(new MethodInsnNode(Opcodes.INVOKESPECIAL, INET_SOCKET_ADDRESS, "<init>", "(Ljava/net/InetAddress;I)V"));
        change(it, handler, INET_SOCKET_ADDRESS);
        it.add(new InsnNode(Opcodes.DUP));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, INET_SOCKET_ADDRESS, "getAddress", "()Ljava/net/InetAddress;"));
        it.add(new InsnNode(Opcodes.SWAP));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, INET_SOCKET_ADDRESS, "getPort", "()I"));
    }

    /** Changes what is on top of the stack. */
    private static void change(ListIterator<AbstractInsnNode> it, Class<?> handler, String type) {
        Transformation.createHandlerForSystemClassloader(it, handler, UnaryOperator.class);
        it.add(new InsnNode(Opcodes.SWAP));
        it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/UnaryOperator", "apply",
                "(Ljava/lang/Object;)Ljava/lang/Object;"));
        it.add(new TypeInsnNode(Opcodes.CHECKCAST, type));
    }
}
