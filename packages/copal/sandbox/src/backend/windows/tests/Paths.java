import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;

/** Says what Java finds in the folder it is given. */
public class Paths {
    interface Question {
        Object ask() throws Exception;
    }

    public static void main(String[] args) {
        Path folder = Path.of(args[0]);
        say(() -> folder.resolve("FILE.txt").toRealPath());
        say(() -> folder.resolve("link").resolve("file.txt").toRealPath());
        say(() -> folder.resolve("missing.txt").toRealPath());
        say(() -> File.createTempFile("test", null).toPath().toRealPath().getFileName() != null);
        say(() -> folder.toFile().getUsableSpace() > 0);
        say(() -> folder.toFile().getTotalSpace() >= folder.toFile().getUsableSpace());
        say(() -> folder.resolve("missing.txt").toFile().getUsableSpace());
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
