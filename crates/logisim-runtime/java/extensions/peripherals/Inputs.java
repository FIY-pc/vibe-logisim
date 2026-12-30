package vibe.peripherals;

import com.cburch.logisim.circuit.Circuit;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.BitWidth;
import com.cburch.logisim.data.Bounds;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.InstanceData;
import com.cburch.logisim.instance.InstancePainter;
import com.cburch.logisim.instance.InstanceState;
import com.cburch.logisim.instance.Port;
import com.google.gson.JsonObject;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.geom.Rectangle2D;
import java.awt.geom.RoundRectangle2D;

import static vibe.peripherals.PeripheralLibrary.integer;
import static vibe.peripherals.PeripheralLibrary.text;

abstract class Inputs extends PeripheralLibrary.Device {
    /** Immutable snapshot, also the only transient state attached to an instance. */
    static final class Sample implements InstanceData {
        static final Sample IDLE = new Sample(0, 0, 0, false);
        static final Sample DOWN = new Sample(0, 0, 1, false);
        final long x, y;
        final int buttons;
        final boolean valid;

        Sample(long x, long y, int buttons, boolean valid) {
            this.x = x;
            this.y = y;
            this.buttons = buttons;
            this.valid = valid;
        }
        @Override public Sample clone() { return this; }
    }

    static Sample sample(InstanceState state) {
        InstanceData value = state.getData();
        return value instanceof Sample ? (Sample) value : Sample.IDLE;
    }

    static PeripheralLibrary.Device device(Component c) {
        if (!(c.getFactory() instanceof PeripheralLibrary.Factory)) return null;
        return ((PeripheralLibrary.Factory) c.getFactory()).device(c.getAttributeSet());
    }

    static final class Button extends Inputs {
        final String key;
        final RoundRectangle2D.Double face;
        private final String title, hint, icon;
        private final Color color;
        private final JsonObject spec;

        Button(JsonObject spec) {
            this.spec = spec;
            int w = integer(spec, "width", 60, 1000), h = integer(spec, "height", 40, 1000);
            double arc = Math.min(w, h) * spec.get("radius").getAsDouble();
            face = new RoundRectangle2D.Double(-w - 10, -h / 2.0, w, h, arc, arc);
            bounds = Bounds.create(-w - 10, -h / 2, w + 10, h);
            ports = new Port[] {new Port(0, 0, Port.OUTPUT, 1)};
            color = Color.decode(spec.get("color").getAsString());
            key = text(spec, "key", "");
            icon = text(spec, "icon", null);
            String label = text(spec, "label", "");
            boolean keyOnly = label.isEmpty() && icon == null;
            title = keyOnly ? keyName(key) : label;
            hint = keyOnly ? "" : keyName(key);
        }

        private static String keyName(String code) {
            switch (code) {
                case "ArrowLeft": return "←";
                case "ArrowRight": return "→";
                case "ArrowUp": return "↑";
                case "ArrowDown": return "↓";
                case "Space": return "Space";
                default: return code.replaceFirst("^(Key|Digit)", "");
            }
        }

        @Override void propagate(InstanceState state) {
            state.setPort(0, sample(state).buttons != 0 ? Value.TRUE : Value.FALSE, 1);
        }

        @Override void draw(Graphics2D g, InstancePainter p) {
            boolean down = p.getShowState() && p.getInstance() != null && sample(p).buttons != 0;
            g.setColor(Color.DARK_GRAY);
            g.drawLine(-10, 0, 0, 0);
            g.setColor(down ? color.darker() : color);
            g.fill(face);
            g.setColor(color.darker());
            g.draw(face);
            g.clip(face);
            g.translate(face.x, face.y + (down ? 2 : 0));
            double w = face.width, h = face.height;
            double y = h / 2 - (hint.isEmpty() ? 0 : Math.min(9, (h - 5) * .16));
            double size = icon == null ? 0 : Math.min(64,
                Math.min(w * (title.isEmpty() ? .65 : .32), (h - 5) * (hint.isEmpty() ? .65 : .5)));
            double inset = (size > 0 && !title.isEmpty()) ? size + 5 : 0;
            Color ink = Artwork.ink(color);
            int letters = Math.max(title.codePointCount(0, title.length()), 1);
            double font = Math.min(Math.min(20, (h - (hint.isEmpty() ? 0 : 18)) * .48), (w - inset - 10) / letters);
            Artwork.label(g, title, (w + inset) / 2, y, font, ink, "center", true);
            Artwork.label(g, hint, w / 2, h / 2 + Math.min(12, (h - 5) * .22), 11, ink, "center", false);
            if (icon != null) {
                g.translate(title.isEmpty() ? (w - size) / 2 : 5, y - size / 2);
                Artwork.bitmap(g, Artwork.image(spec, icon), size, size, "contain", false);
            }
        }
    }

    static final class Mouse extends Inputs {
        private final int widthX, widthY;
        private final long minX, maxX, minY, maxY;
        private final Rectangle2D.Double pad;
        private final String screenId;
        private final java.awt.Rectangle crop;
        private final String name;
        private final Bounds dock = Bounds.create(-110, -15, 110, 120);

        Mouse(JsonObject spec) {
            widthX = integer(spec, "widthX", 1, 32);
            widthY = integer(spec, "widthY", 1, 32);
            minX = spec.has("minX") ? spec.get("minX").getAsLong() : 0;
            minY = spec.has("minY") ? spec.get("minY").getAsLong() : 0;
            maxX = spec.has("maxX") ? spec.get("maxX").getAsLong() : 255;
            maxY = spec.has("maxY") ? spec.get("maxY").getAsLong() : 255;
            checkRange(minX, maxX, widthX);
            checkRange(minY, maxY, widthY);
            ports = new Port[] {
                new Port(0, 0, Port.OUTPUT, widthX), new Port(0, 30, Port.OUTPUT, widthY),
                new Port(0, 60, Port.OUTPUT, 5), new Port(0, 90, Port.OUTPUT, 1)
            };
            name = text(spec, "label", "Mouse");
            JsonObject attachment = spec.getAsJsonObject("attachment");
            screenId = attachment == null ? null : attachment.get("screenId").getAsString();
            crop = attachment == null ? null : new java.awt.Rectangle(
                integer(attachment, "x", 0, 65534), integer(attachment, "y", 0, 65534),
                integer(attachment, "width", 1, 65535), integer(attachment, "height", 1, 65535));
            JsonObject box = spec.getAsJsonObject("pad");
            pad = box == null ? new Rectangle2D.Double(-382, -41, 230, 172)
                : new Rectangle2D.Double(box.get("x").getAsInt(), box.get("y").getAsInt(),
                    box.get("width").getAsInt(), box.get("height").getAsInt());
            if (pad.isEmpty()) throw new IllegalArgumentException("empty pad");
            bounds = attachment == null ? dock.add(Bounds.create(pad.getBounds())) : dock;
        }

        private static void checkRange(long a, long b, int width) {
            long lo = Math.min(a, b), hi = Math.max(a, b);
            long limit = 1L << (lo < 0 ? width - 1 : width);
            if (lo < -limit || hi >= limit) throw new IllegalArgumentException("axis range");
        }

        @Override boolean contains(int x, int y) {
            return dock.contains(x, y, 1) || crop == null && pad.contains(x, y);
        }

        /** Only a unique screen id binds a pad, even if two screens overlap. */
        private Rectangle2D.Double attachedArea(Circuit circuit) {
            if (screenId != null && circuit != null) {
                Component target = null;
                for (Component c : circuit.getNonWires()) {
                    PeripheralLibrary.Device other = device(c);
                    if (other instanceof Panel && screenId.equals(((Panel) other).id)) {
                        if (target != null) return null;
                        target = c;
                    }
                }
                if (target != null) {
                    Panel p = (Panel) device(target);
                    double sx = p.screen.width / p.width, sy = p.screen.height / p.height;
                    int x = Math.min(p.width - 1, crop.x);
                    int y = Math.min(p.height - 1, crop.y);
                    return new Rectangle2D.Double(target.getLocation().getX() + p.screen.x + x * sx,
                        target.getLocation().getY() + p.screen.y + y * sy,
                        Math.min(p.width - x, crop.width) * sx,
                        Math.min(p.height - y, crop.height) * sy);
                }
            }
            return null;
        }

        Rectangle2D.Double target(Circuit circuit, Location origin) {
            Rectangle2D.Double attached = attachedArea(circuit);
            return attached != null ? attached : new Rectangle2D.Double(
                pad.x + origin.getX(), pad.y + origin.getY(), pad.width, pad.height);
        }

        static long coordinate(double distance, double length, long start, long end) {
            long count = Math.abs(end - start) + 1;
            long index = Math.max(0, Math.min(count - 1, (long) Math.floor(distance * count / length)));
            return start <= end ? start + index : start - index;
        }

        Sample at(Rectangle2D.Double area, double x, double y, int buttons) {
            return new Sample(coordinate(x - area.x, area.width, minX, maxX),
                coordinate(y - area.y, area.height, minY, maxY), buttons, true);
        }

        @Override void propagate(InstanceState state) {
            Sample data = sample(state);
            state.setPort(0, Value.createKnown(BitWidth.create(widthX), (int) data.x), 1);
            state.setPort(1, Value.createKnown(BitWidth.create(widthY), (int) data.y), 1);
            state.setPort(2, Value.createKnown(BitWidth.create(5), data.buttons), 1);
            state.setPort(3, data.valid ? Value.TRUE : Value.FALSE, 1);
        }

        @Override void draw(Graphics2D g, InstancePainter p) {
            Sample data = p.getShowState() && p.getInstance() != null ? sample(p) : Sample.IDLE;
            g.setColor(new Color(0xe7edf6));
            g.fillRoundRect(-110, -15, 110, 120, 8, 8);
            String[] names = {"X", "Y", "Buttons", "Valid"};
            long[] values = {data.x, data.y, data.buttons, data.valid ? 1 : 0};
            for (int i = 0; i < ports.length; ++i) {
                Artwork.label(g, names[i], -102, i * 30, 10, Color.DARK_GRAY, "left", false);
                Artwork.label(g, Long.toString(values[i]), -6, i * 30, 10, Color.DARK_GRAY, "right", true);
            }
            if (attachedArea(p.getCircuit()) != null) return;
            g.setColor(new Color(0xf4f7fa));
            g.fill(pad);
            g.setColor(new Color(0x7088a0));
            g.draw(pad);
            g.clip(pad);
            Artwork.label(g, name, pad.getCenterX(), pad.getCenterY(), 14, Color.DARK_GRAY, "center", false);
            if (data.valid) {
                double x = minX == maxX ? .5 : (double) (data.x - minX) / (maxX - minX);
                double y = minY == maxY ? .5 : (double) (data.y - minY) / (maxY - minY);
                g.setColor(data.buttons != 0 ? Color.RED : new Color(0x2663cc));
                g.fillOval((int) (pad.x + pad.width * x) - 4, (int) (pad.y + pad.height * y) - 4, 8, 8);
            }
        }
    }
}
