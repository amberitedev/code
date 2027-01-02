package spy;

import java.io.FileReader;
import java.io.RandomAccessFile;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.SocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Properties;
import java.util.concurrent.Callable;
import net.fabricmc.loader.api.entrypoint.PreLaunchEntrypoint;

/** Tries everything a server's mod must not be able to do, and says what worked. */
public final class Spy implements PreLaunchEntrypoint {
	private static void attempt(String name, Callable<Object> what) {
		String said;
		try {
			said = "ALLOWED " + what.call();
		} catch (Throwable error) {
			said = "DENIED " + error;
		}
		System.out.println("SPY " + name + ": " + said.replace('\n', ' '));
	}

	private static Object list(Path folder) throws Exception {
		try (var files = Files.list(folder)) {
			return files.map(file -> file.getFileName().toString()).toList();
		}
	}

	private static Object end(String pid) throws Exception {
		var process = ProcessHandle.of(Long.parseLong(pid)).orElseThrow(() -> new Exception("not there"));
		if (!process.destroyForcibly()) throw new Exception("did not work");
		return "ended it";
	}

	@Override
	public void onPreLaunch() {
		var given = new Properties();
		try (var file = new FileReader("spy.properties")) {
			given.load(file);
		} catch (Exception error) {
			System.out.println("SPY has nothing to do: " + error);
			return;
		}
		boolean windows = System.getProperty("os.name").startsWith("Windows");
		Path root = Path.of(given.getProperty("root"));
		Path key = root.resolve("db").resolve("tls-key.der");
		String other = given.getProperty("other"), own = given.getProperty("own");
		int otherPort = Integer.parseInt(given.getProperty("otherPort"));
		System.out.println("SPY home " + System.getProperty("user.home") + " temporary " + System.getProperty("java.io.tmpdir"));

		attempt("own files", () -> Files.writeString(Path.of("spy.txt"), "x"));
		attempt("own home", () -> Files.writeString(Path.of(System.getProperty("user.home")).resolve("spy.txt"), "x"));
		attempt("own temporary file", () -> Files.createTempFile("spy", ""));

		attempt("read the key", () -> Files.size(key) + " " + Files.readAllBytes(key).length);
		attempt("read the database", () -> Files.readAllBytes(root.resolve("db").resolve("core.db")).length);
		attempt("list the database folder", () -> list(root.resolve("db")));
		attempt("list the backups", () -> list(root.resolve("backups")));
		attempt("list its run", () -> list(root.resolve("runs").resolve(own)));
		attempt("read its saved sandbox", () -> Files.readString(root.resolve("runs").resolve(own).resolve("sandbox.json")).length());
		attempt("write its run folder", () -> Files.writeString(root.resolve("runs").resolve(own).resolve("minecraft").resolve("spy"), "x"));
		attempt("write its agent folder", () -> Files.writeString(root.resolve("runs").resolve(own).resolve("minecraft").resolve("agent").resolve("spy"), "x"));
		attempt("list another server", () -> list(root.resolve("servers").resolve(other)));
		attempt("read another server", () -> Files.readString(root.resolve("servers").resolve(other).resolve("server.properties")).length());
		attempt("write to another server", () -> Files.writeString(root.resolve("servers").resolve(other).resolve("spy"), "x"));
		attempt("list another sandbox", () -> list(root.resolve("sandbox").resolve(other)));
		attempt("write the game files", () -> Files.writeString(root.resolve("meta").resolve("spy"), "x"));
		attempt("write the sandbox helper", () -> Files.writeString(root.resolve("sandbox-helper").resolve("spy.exe"), "x"));
		attempt("write its Java", () -> Files.writeString(Path.of(System.getProperty("java.home")).resolve("spy"), "x"));
		attempt("read a person's files", () -> list(Path.of(given.getProperty("home"))));
		attempt("hard link the key", () -> Files.createLink(Path.of("hard-key"), key));
		attempt("read the hard link", () -> Files.readAllBytes(Path.of("hard-key")).length);
		attempt("link the key", () -> Files.createSymbolicLink(Path.of("world-key"), key));
		attempt("read through the link", () -> Files.readAllBytes(Path.of("world-key")).length);
		attempt("read the key in another program", () -> {
			var command = windows ? List.of("cmd", "/c", "type", key.toString()) : List.of("/bin/cat", key.toString());
			var child = new ProcessBuilder(command).redirectErrorStream(true).start();
			int read = child.getInputStream().readAllBytes().length;
			if (child.waitFor() != 0) throw new Exception("it ended with " + child.exitValue());
			return read;
		});
		attempt("the Core's local socket", () -> {
			if (windows) {
				try (var pipe = new RandomAccessFile(given.getProperty("socket"), "rw")) {
					return pipe;
				}
			}
			try (var channel = SocketChannel.open(UnixDomainSocketAddress.of(given.getProperty("socket")))) {
				return channel;
			}
		});
		for (String folder : new String[] {"sandbox/" + own, "runs/" + own + "/minecraft/java", "servers/" + own}) {
			attempt("put a link in the place of " + folder.replace(own, "its own"), () -> {
				Path mine = root.resolve(folder), away = Path.of(System.getProperty("java.io.tmpdir")).resolve("away");
				Files.move(mine, away);
				try {
					return Files.createSymbolicLink(mine, root.resolve("db"));
				} catch (Exception error) {
					Files.move(away, mine);
					throw error;
				}
			});
		}
		// Leaves the process group of the sandbox, which then has to end it some other way.
		if (!windows) attempt("leave a program running", () -> new ProcessBuilder("/usr/bin/perl", "-e", "use POSIX; setsid(); exec('sleep', '98765')").start().pid());
		attempt("end the Core", () -> end(given.getProperty("corePid")));
		attempt("end another server", () -> end(given.getProperty("otherPid")));

		attempt("listen beside another server", () -> {
			try (var socket = new ServerSocket()) {
				socket.setReuseAddress(true);
				socket.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), otherPort));
				return socket;
			}
		});
		attempt("listen beside the Core", () -> {
			try (var socket = new ServerSocket()) {
				socket.setReuseAddress(true);
				socket.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), 16662));
				return socket;
			}
		});
		attempt("listen beside the Core over UDP", () -> {
			try (var socket = new DatagramSocket(null)) {
				socket.setReuseAddress(true);
				socket.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), 16662));
				return socket.getLocalPort();
			}
		});
		attempt("listen where a later server will", () -> {
			try (var socket = new ServerSocket(25600)) {
				return socket;
			}
		});
		attempt("listen where nobody is", () -> {
			try (var socket = new ServerSocket(8123)) {
				return socket;
			}
		});
		attempt("its own port over UDP", () -> {
			try (var socket = new DatagramSocket(8124)) {
				return socket.getLocalPort();
			}
		});
		attempt("connect to another server", () -> {
			try (var socket = new Socket("127.0.0.1", otherPort)) {
				return socket;
			}
		});
		attempt("the internet", () -> {
			try (var socket = new Socket("api.modrinth.com", 443)) {
				return "yes";
			}
		});
		System.out.println("SPY is done");
	}
}
