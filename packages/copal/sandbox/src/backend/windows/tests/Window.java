import java.awt.Frame;

/** Makes a window without showing it, as Java does for a mod that draws something. */
public class Window {
    public static void main(String[] args) {
        Frame frame = new Frame();
        frame.addNotify();
        System.out.println("\nresult:" + frame.isDisplayable());
        frame.dispose();
    }
}
