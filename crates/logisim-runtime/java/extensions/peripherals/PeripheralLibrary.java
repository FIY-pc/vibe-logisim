// Fixed, data-only presentation library for standalone Logisim-ITA 2.16 copies.
// The host supplies its Logisim API and Gson. No application bridge is involved.
package vibe.peripherals;

import com.cburch.logisim.data.Attribute;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.Bounds;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.gui.main.Canvas;
import com.cburch.logisim.instance.Instance;
import com.cburch.logisim.instance.InstanceFactory;
import com.cburch.logisim.instance.InstancePainter;
import com.cburch.logisim.instance.InstanceState;
import com.cburch.logisim.instance.Port;
import com.cburch.logisim.tools.AddTool;
import com.cburch.logisim.tools.Library;
import com.cburch.logisim.tools.Tool;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.function.Function;

public final class PeripheralLibrary extends Library {
    private final List<Tool> tools = Arrays.<Tool>asList(
        new AddTool(new Factory("VibePanel", Panel::new)),
        new AddTool(new Factory("VibeVram", VramPanel::new)),
        new AddTool(new Factory("VibeButton", Inputs.Button::new)),
        new AddTool(new Factory("VibeMouse", Inputs.Mouse::new)));

    @Override public String getName() { return "Vibe Peripherals"; }
    @Override public List<Tool> getTools() { return tools; }

    // The serialized attribute includes image data. Keep it intact through
    // native Save As without expanding it in the inspector.
    static final Attribute<String> SPEC = new Attribute<String>("vibeSpec", () -> "Definition") {
        @Override public String parse(String value) { return value; }
        @Override public String toDisplayString(String value) { return "Vibe Logisim"; }
    };

    static final class Factory extends InstanceFactory {
        // Share only immutable definitions. Signal/input state belongs to each
        // CircuitState, including when two placements use identical JSON.
        private final Map<String, Device> definitions = new WeakHashMap<>();
        private final Function<JsonObject, Device> read;

        Factory(String name, Function<JsonObject, Device> read) {
            super(name);
            this.read = read;
            setAttributes(new Attribute<?>[] {SPEC}, new Object[] {""});
        }

        private Device parse(String raw) {
            try {
                if (raw != null && !raw.isEmpty() && raw.length() <= 32 * 1024 * 1024) {
                    JsonObject def = JsonParser.parseString(raw).getAsJsonObject();
                    if (def.get("version").getAsInt() == 1) return read.apply(def);
                }
            } catch (RuntimeException | StackOverflowError damaged) {
                // Malformed or excessively nested JSON in an edited copy.
            }
            return new Device();
        }

        synchronized Device device(AttributeSet attrs) {
            return definitions.computeIfAbsent(attrs.getValue(SPEC), this::parse);
        }

        @Override protected void configureNewInstance(Instance instance) {
            instance.setPorts(device(instance.getAttributeSet()).ports);
            instance.setAttributeReadOnly(SPEC, true);
        }

        @Override public Bounds getOffsetBounds(AttributeSet attrs) {
            return device(attrs).bounds;
        }

        @Override public boolean contains(Location point, AttributeSet attrs) {
            return device(attrs).contains(point.getX(), point.getY());
        }

        @Override public void propagate(InstanceState state) {
            device(state.getAttributeSet()).propagate(state);
        }

        @Override public void paintInstance(InstancePainter painter) {
            Device device = device(painter.getAttributeSet());
            if (device instanceof Inputs && painter.getDestination() instanceof Canvas
                    && painter.getInstance() != null && painter.getShowState() && !painter.isPrintView()) {
                InputSurface.install((Canvas) painter.getDestination());
            }
            Graphics2D g = (Graphics2D) painter.getGraphics().create();
            try {
                g.translate(painter.getLocation().getX(), painter.getLocation().getY());
                g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
                device.draw(g, painter);
            } finally {
                g.dispose();
            }
            painter.drawPorts();
        }
    }

    static class Device {
        Port[] ports = new Port[0];
        Bounds bounds = Bounds.create(0, -14, 104, 28);
        boolean contains(int x, int y) { return bounds.contains(x, y, 1); }
        void propagate(InstanceState state) { }
        void draw(Graphics2D g, InstancePainter p) {
            g.setColor(Color.RED.darker());
            g.drawRect(0, -14, 104, 28);
            g.drawString("Invalid definition", 4, 4);
        }
    }

    static String text(JsonObject a, String key, String fallback) {
        return a.has(key) ? a.get(key).getAsString() : fallback;
    }

    static int integer(JsonObject a, String key, int min, int max) {
        int value = a.get(key).getAsBigDecimal().intValueExact();
        if (value < min || value > max) throw new IllegalArgumentException(key);
        return value;
    }
}
