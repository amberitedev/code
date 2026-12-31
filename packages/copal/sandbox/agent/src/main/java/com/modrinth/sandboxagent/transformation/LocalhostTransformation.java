package com.modrinth.sandboxagent.transformation;

import com.modrinth.sandboxagent.Localhost;
import com.modrinth.sandboxagent.transformer.TransformerMap;
import org.objectweb.asm.Opcodes;
import org.objectweb.asm.tree.*;

import java.lang.instrument.Instrumentation;
import java.util.ListIterator;
import java.util.function.UnaryOperator;

/** Lets {@link Localhost} change where Java connects to, in the places that all its connections go through. */
public class LocalhostTransformation {
    /** Everything but what is below. */
    private static final String NET = "sun/nio/ch/Net";
    /** {@code Socket} up to Java 12. Gone in newer ones. */
    private static final String OLD_SOCKET = "java/net/AbstractPlainSocketImpl";
    private static final String ASYNCHRONOUS = "sun/nio/ch/WindowsAsynchronousSocketChannelImpl";

    private static final String SOCKET_ADDRESS = "java/net/InetSocketAddress";

    public static void register(TransformerMap transformerMap) {
        transformerMap.registerMethod(NET, "connect",
                "(Ljava/net/ProtocolFamily;Ljava/io/FileDescriptor;Ljava/net/InetAddress;I)I",
                (it, isStatic) -> changeAddressAndPort(it, 2));
        transformerMap.registerMethod(OLD_SOCKET, "doConnect", "(Ljava/net/InetAddress;II)V",
                (it, isStatic) -> changeAddressAndPort(it, 1));
        transformerMap.registerMethod(ASYNCHRONOUS, "implConnect",
                "(Ljava/net/SocketAddress;Ljava/lang/Object;Ljava/nio/channels/CompletionHandler;)Ljava/util/concurrent/Future;",
                (it, isStatic) -> {
                    Transformation.createHandlerForSystemClassloader(it, Localhost.class, UnaryOperator.class);
                    it.add(new VarInsnNode(Opcodes.ALOAD, 1));
                    apply(it, "java/net/SocketAddress");
                    it.add(new VarInsnNode(Opcodes.ASTORE, 1));
                    return true;
                });
    }

    /** Java uses all of them itself, so they can be there before us. */
    public static void retransform(Instrumentation inst) {
        for (String name : new String[] {NET, OLD_SOCKET, ASYNCHRONOUS}) {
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

    private static boolean changeAddressAndPort(ListIterator<AbstractInsnNode> it, int address) {
        int port = address + 1;
        Transformation.createHandlerForSystemClassloader(it, Localhost.class, UnaryOperator.class);
        it.add(new TypeInsnNode(Opcodes.NEW, SOCKET_ADDRESS));
        it.add(new InsnNode(Opcodes.DUP));
        it.add(new VarInsnNode(Opcodes.ALOAD, address));
        it.add(new VarInsnNode(Opcodes.ILOAD, port));
        it.add(new MethodInsnNode(Opcodes.INVOKESPECIAL, SOCKET_ADDRESS, "<init>", "(Ljava/net/InetAddress;I)V"));
        apply(it, SOCKET_ADDRESS);
        it.add(new InsnNode(Opcodes.DUP));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, SOCKET_ADDRESS, "getAddress", "()Ljava/net/InetAddress;"));
        it.add(new VarInsnNode(Opcodes.ASTORE, address));
        it.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, SOCKET_ADDRESS, "getPort", "()I"));
        it.add(new VarInsnNode(Opcodes.ISTORE, port));
        return true;
    }

    private static void apply(ListIterator<AbstractInsnNode> it, String result) {
        it.add(new MethodInsnNode(Opcodes.INVOKEINTERFACE, "java/util/function/UnaryOperator", "apply",
                "(Ljava/lang/Object;)Ljava/lang/Object;"));
        it.add(new TypeInsnNode(Opcodes.CHECKCAST, result));
    }
}
