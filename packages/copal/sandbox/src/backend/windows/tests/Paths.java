import java.io.File;
import java.nio.file.FileSystem;
import java.nio.file.FileSystems;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.stream.Stream;

/** Says what Java finds in the folder it is given. */
public class Paths {
    interface Question {
        Object ask() throws Exception;
    }

    public static void main(String[] args) {
        Path folder = Path.of(args[0]);
        Path closed = folder.getParent();
        say(() -> Path.of(closed.toString().toUpperCase(), "Game", "FILE.txt").toRealPath());
        say(() -> folder.resolve("link").resolve("file.txt").toRealPath());
        say(() -> folder.resolve("missing.txt").toRealPath());
        say(() -> File.createTempFile("test", null).toPath().toRealPath().getFileName() != null);
        say(() -> folder.toFile().getUsableSpace() > 0);
        say(() -> folder.resolve("missing.txt").toFile().getUsableSpace());
        say(() -> Files.getFileStore(folder).getUsableSpace() > 0);
        say(() -> Files.getFileStore(Path.of("")).getTotalSpace() > 0);
        say(() -> Files.getFileStore(folder.resolve("missing.txt")));
        say(() -> {
            try (FileSystem zip = FileSystems.newFileSystem(folder.resolve("made.zip"), Map.of("create", "true"))) {
                Files.writeString(zip.getPath("file.txt"), "made");
            }
            return Files.size(folder.resolve("made.zip")) > 0;
        });
        say(() -> Files.isWritable(Path.of(System.getProperty("java.home"), "release")));
        say(() -> closed.resolve("link").resolve("file.txt").toRealPath());
        say(() -> Files.readString(closed.resolve("file.txt")));
        say(() -> {
            try (Stream<Path> files = Files.list(closed)) {
                return files.count();
            }
        });
    }

    private static void say(Question question) {
        String answer;
        try {
            answer = String.valueOf(question.ask());
        } catch (Exception e) {
            answer = e.getClass().getSimpleName();
        }
        System.out.println("result:" + answer);
    }
}
