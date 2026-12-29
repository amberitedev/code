package copal.run.agent;

import java.lang.instrument.ClassFileTransformer;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.nio.charset.StandardCharsets;
import java.security.ProtectionDomain;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * The thread that writes chunks before 1.14, some time after they were saved. It can tell when it has
 * written them all. Changes nothing, only sees which class it is.
 */
final class ChunkWriter implements ClassFileTransformer {
    /** The whole constant, with its kind and length: Paper 1.14 has a "Paper RegionFile IO Thread". */
    private static final byte[] THREAD = "\u0001\u0000\u000eFile IO Thread".getBytes(StandardCharsets.UTF_8);

    private static volatile ClassLoader loader;
    private static volatile String name;

    @Override
    public byte[] transform(
            ClassLoader definedBy, String type, Class<?> redefined, ProtectionDomain domain, byte[] bytes) {
        if (definedBy != null && type != null && ServerTransformer.contains(bytes, THREAD)) {
            loader = definedBy;
            name = type.replace('/', '.');
        }
        return null;
    }

    static boolean exists() {
        return name != null;
    }

    /** Waits until everything that was saved is in its file. Only before 1.14. */
    static void finish(long millis) throws Throwable {
        Class<?> type = Class.forName(name, true, loader);
        Object writer = only(type);
        Method finish = finishMethod(type);
        finish.setAccessible(true);
        // It waits as long as it takes, which can be forever.
        CompletableFuture<Void> finished = new CompletableFuture<>();
        Remote.thread("copal-run chunks", () -> {
            try {
                finish.invoke(writer);
                finished.complete(null);
            } catch (InvocationTargetException error) {
                finished.completeExceptionally(error.getCause());
            } catch (Throwable error) {
                finished.completeExceptionally(error);
            }
        });
        try {
            finished.get(millis, TimeUnit.MILLISECONDS);
        } catch (TimeoutException slow) {
            throw new IllegalStateException("The server did not write its chunks in " + millis / 1000 + " s");
        } catch (ExecutionException error) {
            throw error.getCause();
        }
    }

    private static Object only(Class<?> type) throws ReflectiveOperationException {
        for (Field field : type.getDeclaredFields()) {
            if (Modifier.isStatic(field.getModifiers()) && field.getType() == type) {
                field.setAccessible(true);
                return field.get(null);
            }
        }
        throw new NoSuchFieldException(type.getName() + " does not keep the chunk writer");
    }

    private static Method finishMethod(Class<?> type) throws NoSuchMethodException {
        List<Method> found = new ArrayList<>();
        for (Method method : type.getDeclaredMethods()) {
            if (method.getReturnType() == void.class
                    && method.getParameterTypes().length == 0
                    && Modifier.isPublic(method.getModifiers())
                    && !Modifier.isStatic(method.getModifiers())
                    && !method.getName().equals("run")) {
                found.add(method);
            }
        }
        if (found.size() != 1) {
            throw new NoSuchMethodException("expected one way to wait for the chunk writer, found " + found);
        }
        return found.get(0);
    }
}
