package vibe.peripherals;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.SimulatorEvent;
import com.cburch.logisim.circuit.SimulatorListener;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.gui.main.Canvas;
import com.cburch.logisim.instance.InstanceState;
import com.cburch.logisim.proj.ProjectEvent;
import com.cburch.logisim.proj.ProjectListener;
import com.cburch.logisim.tools.PokeTool;
import java.awt.Toolkit;
import java.awt.Window;
import java.awt.event.FocusAdapter;
import java.awt.event.FocusEvent;
import java.awt.event.HierarchyEvent;
import java.awt.event.KeyEvent;
import java.awt.event.KeyListener;
import java.awt.event.MouseEvent;
import java.awt.event.WindowAdapter;
import java.awt.event.WindowEvent;
import java.awt.geom.Rectangle2D;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import javax.swing.JComponent;
import javax.swing.SwingUtilities;
import javax.swing.event.MouseInputAdapter;
import vibe.peripherals.Inputs.Button;
import vibe.peripherals.Inputs.Mouse;
import vibe.peripherals.Inputs.Sample;

/** The stock poke caret only sees one clicked part, and stock alternate
 * mouse mappings replace it on a secondary click. A transparent child of
 * this particular canvas handles only the device targets while poking.
 * No window/global event hooks, changes to tools or changes to key maps. */
@SuppressWarnings("serial") // Attached to a live Swing canvas only.
final class InputSurface extends JComponent implements KeyListener, ProjectListener, SimulatorListener {
    private static final long serialVersionUID = 1L;
    private final Canvas canvas;
    private final Window window;
    private final ArrayDeque<Change> changes = new ArrayDeque<>();
    private final Map<Integer, Component> keys = new HashMap<>();
    private final Set<Integer> heldAcrossSwitch = new HashSet<>();
    private final Set<Component> active = new HashSet<>();
    private CircuitState owner;
    private Component capture;
    private int pressed;

    static void install(Canvas canvas) {
        if (canvas.getClientProperty(InputSurface.class) != null || !localSheet(canvas)) return;
        canvas.putClientProperty(InputSurface.class, Boolean.TRUE);
        SwingUtilities.invokeLater(() -> {
            if (canvas.getClientProperty(InputSurface.class) != Boolean.TRUE) return;
            InputSurface surface = new InputSurface(canvas);
            canvas.putClientProperty(InputSurface.class, surface);
            canvas.add(surface, 0);
            surface.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
        });
    }

    private final FocusAdapter focus = new FocusAdapter() {
        @Override public void focusLost(FocusEvent e) { blur(); }
    };

    private final WindowAdapter windowFocus = new WindowAdapter() {
        @Override public void windowLostFocus(WindowEvent e) { blur(); }
    };

    private InputSurface(Canvas canvas) {
        this.canvas = canvas;
        window = SwingUtilities.getWindowAncestor(canvas);
        if (window != null) window.addWindowFocusListener(windowFocus);
        setFocusable(false);
        setOpaque(false);
        canvas.addFocusListener(focus);
        canvas.addKeyListener(this);
        canvas.getProject().addProjectListener(this);
        canvas.getProject().getSimulator().addSimulatorListener(this);
        addHierarchyListener(e -> {
            if ((e.getChangeFlags() & HierarchyEvent.SHOWING_CHANGED) != 0 && !isShowing()) blur();
        });
        MouseInputAdapter mouse = new MouseInputAdapter() {
            @Override public void mousePressed(MouseEvent e) { pointer(e, true, false); }
            @Override public void mouseReleased(MouseEvent e) { pointer(e, false, true); }
            @Override public void mouseMoved(MouseEvent e) { pointer(e, false, false); }
            @Override public void mouseDragged(MouseEvent e) {
                if (capture != null) pointer(e, false, false);
            }
        };
        addMouseListener(mouse);
        addMouseMotionListener(mouse);
    }

    @Override public void setBounds(int x, int y, int w, int h) {
        // Keep the canvas layout manager and follow its zoomed extent.
        if (canvas != null) super.setBounds(0, 0, canvas.getWidth(), canvas.getHeight());
    }

    private static boolean localSheet(Canvas canvas) {
        // The canvas identifies the particular instance being inspected.
        // LogisimFile.contains compares circuit identities, excluding library
        // sheets even when their names match a sheet in the open file.
        CircuitState state = canvas.getCircuitState();
        return state != null && state.getProject() == canvas.getProject()
            && canvas.getProject().getLogisimFile().contains(state.getCircuit());
    }

    private boolean enabledHere() {
        return canvas.getProject().getTool() instanceof PokeTool && localSheet(canvas);
    }

    private void blur() {
        // A key released outside this window may never send us keyReleased.
        heldAcrossSwitch.clear();
        release();
    }

    @Override public void projectChanged(ProjectEvent e) {
        switch (e.getAction()) {
            case ProjectEvent.ACTION_SET_FILE:
                release();
                canvas.removeKeyListener(this);
                canvas.removeFocusListener(focus);
                canvas.getProject().removeProjectListener(this);
                canvas.getProject().getSimulator().removeSimulatorListener(this);
                if (window != null) window.removeWindowFocusListener(windowFocus);
                canvas.remove(this);
                canvas.putClientProperty(InputSurface.class, null);
                break;
            case ProjectEvent.ACTION_SET_TOOL:
            case ProjectEvent.ACTION_SET_CURRENT:
            case ProjectEvent.ACTION_SET_STATE:
            case ProjectEvent.ACTION_START:
                // The old and new state can share the same button definition.
                // Do not route auto-repeat to the new instance.
                heldAcrossSwitch.addAll(keys.keySet());
                release();
                break;
            default:
                break;
        }
    }

    private static final class Change {
        final CircuitState owner;
        final Component part;
        final Sample sample;
        final boolean move;

        Change(CircuitState owner, Component part, Sample sample, boolean move) {
            this.move = move;
            this.owner = owner;
            this.part = part;
            this.sample = sample;
        }
    }

    private void publish(Component c, Sample next) {
        publish(c, next, false);
    }

    private void publish(Component c, Sample next, boolean move) {
        if (owner == null) owner = canvas.getCircuitState();
        if (next == Sample.IDLE) active.remove(c);
        else active.add(c);
        synchronized (changes) {
            // A move can replace a move, never the transition that started a
            // drag. Emit every press/release in its own propagation cycle.
            Change last = changes.peekLast();
            if (last != null && last.owner == owner && last.part == c
                    && last.sample.buttons == next.buttons && last.sample.valid == next.valid) {
                if (!next.valid || last.sample.x == next.x && last.sample.y == next.y) return;
                if (last.move && move) changes.removeLast();
            }
            changes.addLast(new Change(owner, c, next, move));
        }
        canvas.getProject().getSimulator().requestPropagate();
    }

    @Override public void propagationCompleted(SimulatorEvent e) {
        // ITA copies and clears its dirty list in two steps. Writing from
        // the event thread between them can leave a released key high.
        // This callback runs on the simulator thread after that interval.
        Change change;
        synchronized (changes) {
            change = changes.pollFirst();
        }
        if (change == null) return;
        if (change.owner.getCircuit().contains(change.part)) {
            InstanceState state = change.owner.getInstanceState(change.part);
            state.setData(change.sample);
            change.owner.markComponentAsDirty(change.part);
        }
        e.getSource().requestPropagate();
    }

    @Override public void simulatorStateChanged(SimulatorEvent e) { }
    @Override public void tickCompleted(SimulatorEvent e) { }

    private void release() {
        keys.clear();
        capture = null;
        pressed = 0;
        // The project may already point at a different sheet. Clear the
        // original state even if this circuit isn't currently propagating.
        for (Component c : new HashSet<>(active)) publish(c, Sample.IDLE);
        active.clear();
        owner = null;
    }

    private static String code(int key) {
        if (key >= KeyEvent.VK_A && key <= KeyEvent.VK_Z) return "Key" + (char) key;
        if (key >= KeyEvent.VK_0 && key <= KeyEvent.VK_9) return "Digit" + (char) key;
        switch (key) {
            case KeyEvent.VK_SPACE: return "Space";
            case KeyEvent.VK_LEFT: return "ArrowLeft";
            case KeyEvent.VK_RIGHT: return "ArrowRight";
            case KeyEvent.VK_UP: return "ArrowUp";
            case KeyEvent.VK_DOWN: return "ArrowDown";
            default: return null;
        }
    }

    private void button(Component c) {
        // A key and a mouse may hold the same button at the same time.
        publish(c, c == capture || keys.containsValue(c) ? Sample.DOWN : Sample.IDLE);
    }

    @Override public void keyPressed(KeyEvent e) {
        if (e.isConsumed() || !canvas.isFocusOwner() || !enabledHere()
                || e.isAltDown() || e.isMetaDown() || e.isControlDown() || e.isShiftDown() || e.isAltGraphDown()) return;
        int key = e.getKeyCode();
        String name = code(key);
        if (name == null) return;
        if (!heldAcrossSwitch.contains(key) && !keys.containsKey(key)) {
            Component found = null;
            for (Component c : canvas.getCircuit().getNonWires()) {
                PeripheralLibrary.Device device = Inputs.device(c);
                if (device instanceof Button && name.equals(((Button) device).key)) {
                    if (found != null) return; // Duplicate bindings are ambiguous.
                    found = c;
                }
            }
            if (found == null) return;
            keys.put(key, found);
            button(found);
        }
        e.consume();
    }

    @Override public void keyReleased(KeyEvent e) {
        if (heldAcrossSwitch.remove(e.getKeyCode())) {
            e.consume();
            return;
        }
        Component c = keys.remove(e.getKeyCode());
        if (c == null) return;
        button(c);
        e.consume();
    }

    @Override public void keyTyped(KeyEvent e) { }

    private Component hit(double x, double y) {
        if (!enabledHere()) return null;
        Component result = null;
        for (Component c : canvas.getCircuit().getNonWires()) {
            PeripheralLibrary.Device device = Inputs.device(c);
            Location loc = c.getLocation();
            if (device instanceof Button && ((Button) device).face.contains(x - loc.getX(), y - loc.getY()))
                return c;
            if (device instanceof Mouse && ((Mouse) device).target(canvas.getCircuit(), loc).contains(x, y))
                result = c;
        }
        return result;
    }

    @Override public boolean contains(int x, int y) {
        // This child sees raw pixels before Canvas.repairMouseEvent.
        double zoom = canvas.getZoomFactor();
        return hit(x / zoom, y / zoom) != null;
    }

    static int physicalButton(int awt, boolean x11) {
        // XToolkit removes only the vertical wheel's X buttons (4/5).
        // X buttons 6/7 are horizontal scroll and 8/9 are the side pair.
        if (x11 && awt > 3) return awt == 6 || awt == 7 ? awt - 2 : 0;
        return awt;
    }

    private void pointer(MouseEvent e, boolean down, boolean up) {
        if (!enabledHere() || up && capture == null || window != null && !window.isActive() && !down) return;
        double zoom = canvas.getZoomFactor();
        double x = e.getX() / zoom, y = e.getY() / zoom;
        Component c = capture != null ? capture : hit(x, y);
        if (c == null) return;
        int number = physicalButton(e.getButton(),
            Toolkit.getDefaultToolkit().getClass().getName().endsWith(".XToolkit"));
        if ((up || down) && (number < 1 || number > 5)) return;
        if (down) canvas.requestFocusInWindow();
        PeripheralLibrary.Device device = Inputs.device(c);
        if (device instanceof Button) {
            if (number != MouseEvent.BUTTON1) return;
            capture = down ? c : null;
            button(c);
        } else if (device instanceof Mouse) {
            Mouse mouse = (Mouse) device;
            // The bus is in physical left/middle/right/back/forward order.
            // Preserve other buttons on chord transitions.
            if (down) pressed |= 1 << (number - 1);
            if (up) pressed &= ~(1 << (number - 1));
            capture = pressed == 0 ? null : c;
            Rectangle2D.Double region = mouse.target(canvas.getCircuit(), c.getLocation());
            publish(c, mouse.at(region, x, y, pressed), !down && !up);
        }
    }
}
