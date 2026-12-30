package copal.run.agent;
import java.io.*; import java.util.*; import java.util.zip.*;
final class Verify {
    static byte[] all(InputStream in) throws IOException { ByteArrayOutputStream o = new ByteArrayOutputStream(); byte[] b = new byte[65536]; for (int n; (n = in.read(b)) > 0;) o.write(b, 0, n); return o.toByteArray(); }
    static Map<String, byte[]> classes(InputStream jar) throws IOException {
        Map<String, byte[]> m = new HashMap<>(); ZipInputStream z = new ZipInputStream(jar);
        for (ZipEntry e; (e = z.getNextEntry()) != null;) {
            if (e.getName().startsWith("META-INF/versions/") && e.getName().endsWith(".jar")) m.putAll(classes(new ByteArrayInputStream(all(z))));
            else if (e.getName().endsWith(".class")) m.put(e.getName().replace(".class", ""), all(z));
        }
        return m;
    }
    public static void main(String[] a) throws Exception {
        for (String jar : a) {
            Map<String, byte[]> m; try (InputStream in = new BufferedInputStream(new FileInputStream(jar))) { m = classes(in); }
            StringBuilder line = new StringBuilder(new File(jar).getName() + " (" + m.size() + "):");
            PrintStream err = System.err; System.setErr(new PrintStream(new OutputStream() { public void write(int b) { } }) { @Override public void println(String l) { line.append("\n   SAYS ").append(l); } });
            Map<String, byte[]> changed = new TreeMap<>();
            for (Map.Entry<String, byte[]> e : m.entrySet()) {
                byte[] r = new SafeWriteTransformer().transform(Verify.class.getClassLoader(), e.getKey(), null, null, e.getValue());
                if (r != null) changed.put(e.getKey(), r);
            }
            ClassLoader l = new ClassLoader(ClassLoader.getSystemClassLoader()) { @Override protected Class<?> findClass(String n) throws ClassNotFoundException {
                String k = n.replace('.', '/'); byte[] b = changed.containsKey(k) ? changed.get(k) : m.get(k);
                if (b == null) throw new ClassNotFoundException(n); return defineClass(n, b, 0, b.length); } };
            for (String c : changed.keySet()) {
                String how; try { Class.forName(c.replace('/', '.'), true, l); how = "verified"; }
                catch (VerifyError | ClassFormatError e) { how = "BROKEN " + e; }
                catch (Throwable e) { Throwable t = e; while (t.getCause() != null) t = t.getCause(); how = "not loaded: " + t.toString().split("\n")[0]; }
                line.append("\n   changed ").append(c).append(": ").append(how);
            }
            System.setErr(err); System.out.println(line);
        }
    }
}
