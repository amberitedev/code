package copal.run.agent;

import org.objectweb.asm.Type;
import org.objectweb.asm.tree.AbstractInsnNode;
import org.objectweb.asm.tree.ClassNode;
import org.objectweb.asm.tree.MethodInsnNode;
import org.objectweb.asm.tree.MethodNode;

/**
 * Everything a method calls, in order, as text. How Minecraft writes a world is only changed in
 * methods that do exactly what the ones we read do. Its own names differ per version and loader, so
 * of those only the types are kept, each as {@code ?}, and {@code this} for the class itself.
 */
final class Calls {
    private Calls() {}

    static String of(ClassNode node, MethodNode method) {
        StringBuilder calls = new StringBuilder();
        for (AbstractInsnNode instruction : method.instructions.toArray()) {
            if (instruction instanceof MethodInsnNode) {
                calls.append(calls.length() == 0 ? "" : " ").append(one(node, (MethodInsnNode) instruction));
            }
        }
        return calls.toString();
    }

    private static String one(ClassNode node, MethodInsnNode call) {
        if (isKnown(call.owner)) {
            return simple(call.owner) + "." + call.name;
        }
        StringBuilder types = new StringBuilder(call.owner.equals(node.name) ? "this(" : "?(");
        for (Type type : Type.getArgumentTypes(call.desc)) {
            types.append(types.charAt(types.length() - 1) == '(' ? "" : ",").append(name(type));
        }
        return types.append(")").append(name(Type.getReturnType(call.desc))).toString();
    }

    private static String name(Type type) {
        if (type.getSort() != Type.OBJECT) {
            return type.getDescriptor();
        }
        return isKnown(type.getInternalName()) ? simple(type.getInternalName()) : "?";
    }

    private static boolean isKnown(String name) {
        return name.startsWith("java/") || name.startsWith("org/apache/logging/log4j/") || name.startsWith("org/slf4j/");
    }

    private static String simple(String name) {
        return name.substring(name.lastIndexOf('/') + 1);
    }
}
