// Run in a separate headless JVM with only the stock Logisim-ITA 2.16
// JAR and this test on the classpath. The exported circuit must load its
// own peripheral library and contain all of its artwork.
import com.cburch.logisim.circuit.Circuit;
import com.cburch.logisim.circuit.CircuitMutation;
import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.SimulatorEvent;
import com.cburch.logisim.circuit.SimulatorListener;
import com.cburch.logisim.circuit.SubcircuitFactory;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.ComponentDrawContext;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.file.Loader;
import com.cburch.logisim.file.LogisimFile;
import com.cburch.logisim.gui.main.Canvas;
import com.cburch.logisim.proj.Project;
import com.cburch.logisim.tools.PokeTool;
import com.cburch.logisim.tools.Tool;
import java.awt.Graphics2D;
import java.awt.event.FocusEvent;
import java.awt.event.FocusListener;
import java.awt.event.KeyEvent;
import java.awt.event.KeyListener;
import java.awt.event.MouseEvent;
import java.awt.image.BufferedImage;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import javax.swing.SwingUtilities;

public final class PeripheralExportTest implements SimulatorListener {
    // Mark, X, Y, buttons, valid and A, in input order on the panel.
    private static final int[] WIDTHS = {1, 9, 8, 5, 1, 1};
    private static final int[] SOURCE_Y = {90, 160, 190, 220, 250, 330};
    private static final int[] IDLE = new int[6];

    private final Loader loader = new Loader(null);
    private final LogisimFile file;
    private final Circuit root;
    private final Project project;
    private final BlockingQueue<int[]> frames = new LinkedBlockingQueue<>();
    private Canvas canvas;
    private java.awt.Component surface;

    private PeripheralExportTest(File path) throws Exception {
        // A saved absolute path may still work on this machine and break
        // when the recipient moves the entire folder.
        String xml = new String(Files.readAllBytes(path.toPath()), StandardCharsets.UTF_8);
        check(xml.contains("jar#libraries/vibe-peripherals.jar#vibe.peripherals.PeripheralLibrary"),
            "Missing relative peripheral library");
        file = loader.openLogisimFile(path);
        root = file.getMainCircuit();
        // Frame selects the first toolbar tool on open. Preserve that
        // behavior without creating a native window in the test.
        project = new Project(file) {
            @Override public Tool getTool() { return getOptions().getToolbarData().getFirstTool(); }
        };
        check(project.getTool() instanceof PokeTool, "Poke tool must be active on open");
        project.getSimulator().addSimulatorListener(this);
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private Map<String, String> connections() {
        Map<String, String> specs = new LinkedHashMap<>();
        for (Component part : root.getNonWires()) {
            String name = part.getFactory().getName();
            Location at = part.getLocation();
            int start, count;
            boolean input = "VibePanel".equals(name);
            if (input) {
                start = 0;
                count = WIDTHS.length;
            } else if ("VibeMouse".equals(name)) {
                start = 1;
                count = 4;
            } else {
                check("VibeButton".equals(name), "Unexpected component " + name);
                start = at.getY() == SOURCE_Y[0] ? 0 : 5;
                count = 1;
            }
            check(part.getEnds().size() == count, name + " port count");
            for (int i = 0; i < count; ++i) {
                EndData end = part.getEnd(i);
                int lane = start + i;
                Location pin = input ? Location.create(430, 90 + 20 * lane)
                                     : Location.create(220, SOURCE_Y[lane]);
                check(end.getLocation().equals(pin) && end.isInput() == input
                    && end.isOutput() != input && end.getWidth().getWidth() == WIDTHS[lane],
                    "Wrong terminal at " + pin);
            }
            AttributeSet attrs = part.getAttributeSet();
            String spec = (String) attrs.getValue(attrs.getAttribute("vibeSpec"));
            check(specs.put(name + at, spec) == null, "Duplicate " + at);
        }
        check(specs.size() == 4, "Missing devices");
        return specs;
    }

    @Override public void simulatorStateChanged(SimulatorEvent e) { }
    @Override public void tickCompleted(SimulatorEvent e) { }
    @Override public void propagationCompleted(SimulatorEvent e) {
        // The simulator exposes the root, while the canvas can be inside
        // one of several instances sharing the same circuit definition.
        CircuitState state = project.getCircuitState();
        if (state.getCircuit() != root) return;
        int[] values = new int[WIDTHS.length];
        for (int i = 0; i < values.length; ++i) {
            Value value = state.getValue(Location.create(430, 90 + 20 * i));
            values[i] = value.isFullyDefined() ? value.toIntValue() : -1;
        }
        frames.add(values);
    }

    private void expect(Runnable input, int... expected) throws Exception {
        frames.clear();
        SwingUtilities.invokeAndWait(input);
        project.getSimulator().requestPropagate();
        long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        int[] latest = null;
        while (true) {
            int[] values = frames.poll(until - System.nanoTime(), TimeUnit.NANOSECONDS);
            if (values == null) throw new AssertionError("Panel expected "
                + Arrays.toString(expected) + ", observed " + Arrays.toString(latest));
            if (Arrays.equals(values, expected)) return;
            latest = values;
        }
    }

    private static void pixel(BufferedImage image, int x, int y, int color) {
        int actual = image.getRGB(x, y) & 0xffffff;
        check(actual == color, "Pixel " + x + "," + y + " was " + Integer.toHexString(actual));
    }

    private void paint(boolean mark, boolean other, int center) {
        paint(project.getCircuitState(), mark, other, center);
    }

    private void paint(CircuitState state, boolean mark, boolean other, int center) {
        BufferedImage image = new BufferedImage(1060, 440, BufferedImage.TYPE_INT_RGB);
        Graphics2D g = image.createGraphics();
        try {
            root.draw(new ComponentDrawContext(canvas, root, state, g, g), null);
        } finally {
            g.dispose();
        }
        pixel(image, 595, 170, 0xebf3fc);
        pixel(image, 967, 320, 0xf47414); // panel image
        pixel(image, 106, 84, 0xf47414);  // button icon
        pixel(image, 554, 323, mark ? 0xcb402d : 0x107764);
        pixel(image, 699, 323, other ? 0xcb402d : 0x107764);
        pixel(image, 760, 215, center);
    }

    private boolean dispatchKey(int code, boolean down) {
        KeyEvent event = new KeyEvent(canvas, down ? KeyEvent.KEY_PRESSED : KeyEvent.KEY_RELEASED,
            0, 0, code, KeyEvent.CHAR_UNDEFINED);
        for (KeyListener listener : canvas.getKeyListeners()) {
            if (down) listener.keyPressed(event);
            else listener.keyReleased(event);
        }
        return event.isConsumed();
    }

    private void key(int code, boolean down) {
        check(dispatchKey(code, down), "No key binding for " + code);
    }

    private void pointer(int action, int x, int y, int number) {
        // A headless toolkit rejects physical side buttons in the constructor.
        surface.dispatchEvent(new MouseEvent(surface, action, 0, 0, x, y, 0, false, 0) {
            @Override public int getButton() { return number; }
        });
    }

    private void blur() {
        FocusEvent lost = new FocusEvent(canvas, FocusEvent.FOCUS_LOST);
        for (FocusListener listener : canvas.getFocusListeners()) listener.focusLost(lost);
    }

    private static Component copyButton(Component button, int x) {
        return button.getFactory().createComponent(Location.create(x, button.getLocation().getY()),
            (AttributeSet) button.getAttributeSet().clone());
    }

    private void verifyInstances() throws Exception {
        Circuit parent = file.getCircuit("other");
        SubcircuitFactory module = root.getSubcircuitFactory();
        Component left = null, right = null;
        for (Component part : parent.getNonWires()) {
            if (part.getFactory() != module) continue;
            check(part.getEnds().isEmpty(), "Obsolete mouse terminal on parent");
            if (part.getLocation().equals(Location.create(100, 100))) left = part;
            if (part.getLocation().equals(Location.create(300, 100))) right = part;
        }
        check(left != null && right != null, "Expected both exported controls");
        CircuitMutation layout = new CircuitMutation(parent);
        // The parent has two buttons bound to A, both clickable but ambiguous
        // for keyboard input. A foreign sheet has the same name as our module.
        Circuit foreign = new Circuit(root.getName());
        CircuitMutation buttons = new CircuitMutation(foreign);
        for (Component part : root.getNonWires()) {
            if ("VibeButton".equals(part.getFactory().getName()) && part.getLocation().getY() == SOURCE_Y[5]) {
                layout.add(copyButton(part, 220));
                layout.add(copyButton(part, 420));
                buttons.add(copyButton(part, 220));
            }
        }
        buttons.execute(project);
        layout.execute(project);
        file.setMainCircuit(parent);
        CircuitState outer = new CircuitState(project, parent);
        outer.getPropagator().propagate();
        CircuitState a = module.getSubstate(outer, left);
        CircuitState b = module.getSubstate(outer, right);
        check(a != b && a.isSubstate() && b.isSubstate(), "Expected separate child states");
        expect(() -> {
            project.setCircuitState(new CircuitState(project, foreign));
            check(!surface.contains(135, 330) && !dispatchKey(KeyEvent.VK_A, true),
                "Input escaped to another file");
            project.setCircuitState(outer);
            check(surface.contains(135, 330) && surface.contains(335, 330) && !dispatchKey(KeyEvent.VK_A, true),
                "A repeated binding must not pick a button arbitrarily");
            check(!surface.contains(760, 215) && !dispatchKey(KeyEvent.VK_SPACE, true),
                "The parent must not forward input to hidden devices");
            project.setCircuitState(a);
            check(surface.contains(760, 215), "No mouse target inside child");
            key(KeyEvent.VK_SPACE, true);
            pointer(MouseEvent.MOUSE_PRESSED, 760, 215, 1);
        }, 1, 160, 90, 1, 1, 0);
        expect(() -> {
            paint(true, false, 0xcb402d);
            paint(b, false, false, 0xebf3fc);
            project.setCircuitState(b);
            // A held key can repeat before the physical release arrives.
            dispatchKey(KeyEvent.VK_SPACE, true);
            pointer(MouseEvent.MOUSE_DRAGGED, 760, 215, 0);
            key(KeyEvent.VK_A, true);
        }, 0, 0, 0, 0, 0, 1);
        expect(() -> {
            paint(a, false, false, 0xebf3fc);
            paint(false, true, 0xebf3fc);
            dispatchKey(KeyEvent.VK_SPACE, false);
            key(KeyEvent.VK_SPACE, true);
            pointer(MouseEvent.MOUSE_PRESSED, 760, 215, 3);
        }, 1, 160, 90, 4, 1, 1);
        expect(this::blur, IDLE);
        // Key-up can be lost outside the window. A fresh press must work.
        expect(() -> key(KeyEvent.VK_SPACE, true), 1, 0, 0, 0, 0, 0);
        expect(() -> {
            project.setCircuitState(outer);
            dispatchKey(KeyEvent.VK_SPACE, false);
            project.setCircuitState(b);
        }, IDLE);
        expect(() -> {
            // A standalone sheet in this file is also a valid input target.
            project.setCircuitState(new CircuitState(project, root));
            key(KeyEvent.VK_A, true);
        }, 0, 0, 0, 0, 0, 1);
        expect(() -> key(KeyEvent.VK_A, false), IDLE);
    }

    private Map<String, String> verify(File copy) throws Exception {
        try {
            Map<String, String> specs = connections();
            expect(() -> {
                canvas = new Canvas(project) {
                    @Override public boolean isFocusOwner() { return true; }
                    @Override public double getZoomFactor() { return 1.0; }
                };
                canvas.setSize(1060, 440);
            }, IDLE);
            SwingUtilities.invokeAndWait(() -> paint(false, false, 0xebf3fc));
            expect(() -> {
                check(canvas.getComponentCount() == 1, "Missing or repeated input surface");
                surface = canvas.getComponent(0);
                check(surface.contains(760, 215) && !surface.contains(40, 40), "Hit area");
                key(KeyEvent.VK_SPACE, true);
            }, 1, 0, 0, 0, 0, 0);
            expect(() -> {
                key(KeyEvent.VK_A, true);
                for (int n = 1; n <= 5; ++n) pointer(MouseEvent.MOUSE_PRESSED, 760, 215, n);
            }, 1, 160, 90, 31, 1, 1);
            SwingUtilities.invokeAndWait(() -> paint(true, true, 0xcb402d));
            // Saving with keys down must not persist the input state.
            if (copy != null) check(loader.save(file, copy), "Save failed");
            expect(() -> {
                key(KeyEvent.VK_SPACE, false);
                pointer(MouseEvent.MOUSE_RELEASED, 760, 215, 3);
            }, 0, 160, 90, 27, 1, 1);
            SwingUtilities.invokeAndWait(() -> paint(false, true, 0x107764));
            expect(() -> pointer(MouseEvent.MOUSE_DRAGGED, 1030, 400, 0), 0, 319, 179, 27, 1, 1);
            expect(this::blur, IDLE);
            expect(() -> pointer(MouseEvent.MOUSE_PRESSED, 135, 90, 1), 1, 0, 0, 0, 0, 0);
            expect(() -> {
                key(KeyEvent.VK_A, true);
                pointer(MouseEvent.MOUSE_RELEASED, 135, 90, 1);
            }, 0, 0, 0, 0, 0, 1);
            expect(() -> {
                check(file.getCircuit("other") != null, "Missing second sheet");
                project.setCurrentCircuit(file.getCircuit("other"));
                check(!surface.contains(760, 215), "Stale mouse target after changing sheets");
                dispatchKey(KeyEvent.VK_A, false);
                project.setCurrentCircuit(root);
            }, IDLE);
            if (copy == null) verifyInstances();
            return specs;
        } finally {
            project.getSimulator().shutDown();
        }
    }

    public static void main(String[] args) {
        try {
            File original = new File(args[0]).getAbsoluteFile();
            File copy = File.createTempFile("saved copy ", ".circ", original.getParentFile());
            try {
                Map<String, String> before = new PeripheralExportTest(original).verify(copy);
                Map<String, String> after = new PeripheralExportTest(copy).verify(null);
                check(before.equals(after), "Definitions changed after saving");
            } finally {
                Files.deleteIfExists(copy.toPath());
            }
            System.out.println("Standalone export: wiring, artwork, input, release and reopening passed");
            System.exit(0);
        } catch (Throwable error) {
            error.printStackTrace();
            System.exit(1);
        }
    }
}
