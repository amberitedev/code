package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.Localhost;
import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

import java.lang.instrument.Instrumentation;
import java.util.ListIterator;
import java.util.function.UnaryOperator;

/**
 * Lets {@link Localhost} change where Java connects to. This is as late as it can be, so that a channel
 * still says the address it was given. UDP goes through {@code Net.connect} too, which has to stay as it is.
 */
public class LocalhostTransformation {
    private static final String CHANNEL = "sun/nio/ch/SocketChannelImpl";
    private static final String SOCKET = "sun/nio/ch/NioSocketImpl";
    /** {@code Socket} up to Java 12. Gone in newer ones. */
    private static final String OLD_SOCKET = "java/net/AbstractPlainSocketImpl";

    private static final String INET_SOCKET_ADDRESS = "java/net/InetSocketAddress";

    public static void register(TransformerMap transformerMap) {
        transformerMap.registerMethod(CHANNEL, "connect", "(Ljava/net/SocketAddress;)Z",
                (it, isStatic) -> changeWhatNetConnectGets(it));
        transformerMap.registerMethod(CHANNEL, "blockingConnect", "(Ljava/net/SocketAddress;J)V",
                (it, isStatic) -> changeWhatNetConnectGets(it));
        transformerMap.registerMethod(SOCKET, "connect", "(Ljava/net/SocketAddress;I)V",
                (it, isStatic) -> changeWhatNetConnectGets(it));
        transformerMap.registerMethod(OLD_SOCKET, "doConnect", "(Ljava/net/InetAddress;II)V", (it, isStatic) -> {
            it.add(new VarInsnNode(Opcodes.ALOAD, 1));
            it.add(new VarInsnNode(Opcodes.ILOAD, 2));
            changeAddressAndPort(it);
            it.add(new VarInsnNode(Opcodes.ISTORE, 2));
            it.add(new VarInsnNode(Opcodes.ASTORE, 1));
            return true;
        });
    }

    /** Java uses them itself, so they can be there before us. */
    public static void retransform(Instrumentation inst) {
        for (String name : new String[] {CHANNEL, SOCKET, OLD_SOCKET}) {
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

    private static boolean changeWhatNetConnectGets(ListIterator<AbstractInsnNode> it) {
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
                change(it, "java/net/SocketAddress");
                return true;
            }
            if (call.desc.endsWith("Ljava/net/InetAddress;I)I")) {
                changeAddressAndPort(it);
                return true;
            }
            return false;
        }
        return false;
    }

    /** Changes the address and port on top of the stack. */
    private static void changeAddressAndPort(ListIterator<AbstractInsnNode> it) {
        it.add(new TypeInsnNode(Opcodes.NEW, INET_SOCKET_ADDRESS));
        // Twice below both: once to create it, once to keep it
        it.add(new InsnNode(Opcodes.DUP_X2));
        it.add(new InsnNode(Opcodes.DUP_X2));
        it.add(new InsnNode(Opcodes.POP));
        it.add(new MethodInsnNode(Opcodes.INVOKESPECIAL, INET_SOCKET_ADDRESS, "<init>", "(Ljava/net/InetAddress;I)V"));
        change(it, INET_SOCKET_ADDRESS);
        it.add(new InsnNode(Opcodes.DUP));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, INET_SOCKET_ADDRESS, "getAddress", "()Ljava/net/InetAddress;"));
        it.add(new InsnNode(Opcodes.SWAP));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, INET_SOCKET_ADDRESS, "getPort", "()I"));
    }

    /** Changes the socket address on top of the stack. */
    private static void change(ListIterator<AbstractInsnNode> it, String type) {
        Transformation.createHandlerForSystemClassloader(it, Localhost.class, UnaryOperator.class);
        it.add(new InsnNode(Opcodes.SWAP));
        it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/UnaryOperator", "apply",
                "(Ljava/lang/Object;)Ljava/lang/Object;"));
        it.add(new TypeInsnNode(Opcodes.CHECKCAST, type));
    }
}
