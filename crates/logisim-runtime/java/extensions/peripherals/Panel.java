package vibe.peripherals;

import com.cburch.logisim.data.Bounds;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.InstancePainter;
import com.cburch.logisim.instance.Port;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;

import java.awt.AlphaComposite;
import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.Shape;
import java.awt.geom.Ellipse2D;
import java.awt.geom.Line2D;
import java.awt.geom.Rectangle2D;
import java.awt.geom.RoundRectangle2D;

import static vibe.peripherals.PeripheralLibrary.integer;
import static vibe.peripherals.PeripheralLibrary.text;

/** A live panel and its input dock. The drawing origin is independent of
 * the electrical origin. Both painting and pointer mapping use this layout. */
class Panel extends PeripheralLibrary.Device {
    final String id;
    final int width, height;
    final Rectangle2D.Double screen;
    private final JsonObject spec;
    private final Formula formula = new Formula();
    private final JsonArray layers;
    private final String[] labels;
    private final Bounds dock;

    Panel(JsonObject spec) {
        this.spec = spec;
        if (!"live".equals(text(spec, "update", ""))) throw new IllegalArgumentException("update");
        id = text(spec, "screenId", null);
        width = spec.getAsJsonArray("size").get(0).getAsInt();
        height = spec.getAsJsonArray("size").get(1).getAsInt();
        layers = spec.getAsJsonArray("layers");
        for (JsonElement layer : layers) {
            String type = layer.getAsJsonObject().get("kind").getAsString();
            if (!"text".equals(type) && !"rect".equals(type) && !"ellipse".equals(type)
                    && !"line".equals(type) && !"image".equals(type) && !"group".equals(type))
                throw new IllegalArgumentException("layer");
        }
        JsonArray pins = spec.getAsJsonArray("inputs");
        if (Math.min(width, height) < 1 || Math.max(width, height) > 65535 || pins.size() > 64)
            throw new IllegalArgumentException("panel size");
        ports = new Port[pins.size()];
        labels = new String[ports.length];
        int dockWidth = 26;
        for (int i = 0; i < ports.length; i++) {
            JsonObject pin = pins.get(i).getAsJsonObject();
            int bits = integer(pin, "width", 1, 32);
            String name = pin.get("name").getAsString();
            formula.add(name, i, bits);
            labels[i] = shortName(name);
            dockWidth = Math.max(dockWidth, labelWidth(labels[i]) + 15);
            ports[i] = new Port(0, 20 * i, Port.INPUT, bits);
        }
        dock = ports.length == 0 ? null : Bounds.create(0, -10, dockWidth, ports.length * 20);
        screen = layout(spec.getAsJsonObject("screen"));
        bounds = Bounds.create(screen.getBounds());
        if (dock != null) bounds = bounds.add(dock);
    }

    private static int labelWidth(String name) {
        return name.codePoints().map(c -> c < 128 ? 6 : 10).sum();
    }

    private static String shortName(String name) {
        if (labelWidth(name) <= 60) return name;
        int[] chars = name.codePoints().toArray();
        int keep = chars.length - 2;
        int width = labelWidth(name) + 10;
        while (width > 60) width -= chars[--keep] < 128 ? 6 : 10;
        return new String(chars, 0, keep) + "…" + new String(chars, chars.length - 2, 2);
    }

    private Rectangle2D.Double layout(JsonObject position) {
        double x = dock == null ? 0 : Math.ceil((dock.getWidth() + 10) / 10.0) * 10;
        double scale = Math.min((220 - x) / width, Math.max(120, Math.min(180, ports.length * 20)) / (double) height);
        if (position != null) {
            x = position.get("x").getAsDouble();
            scale = position.get("extent").getAsDouble() / Math.max(width, height);
        }
        double w = width * scale, h = height * scale;
        double y = position == null ? Math.round((Math.max(0, ports.length - 1) * 20 - h) / 2)
                                    : position.get("y").getAsDouble();
        if (!Double.isFinite(x + y + w + h) || Math.max(Math.abs(x), Math.abs(y)) > 131070
                || Math.max(w, h) > 65535.001 || scale <= 0) throw new IllegalArgumentException("placement");
        if (dock != null) {
            // Same minimum displacement and tie order as screenLayout.clearDock.
            double right = dock.getWidth() + 10 - x, left = x + w + 10;
            double above = y + h + 20, below = dock.getHeight() - y;
            double shift = Math.min(Math.min(left, right), Math.min(above, below));
            if (shift > 0) {
                if (shift == right) x += right;
                else if (shift == left) x -= left;
                else if (shift == above) y -= above;
                else y += below;
            }
        }
        return new Rectangle2D.Double(x, y, w, h);
    }

    @Override boolean contains(int x, int y) {
        return screen.contains(x, y) || dock != null && dock.contains(x, y, 1);
    }

    @Override void draw(Graphics2D g, InstancePainter p) {
        Value[] values = new Value[ports.length];
        if (dock != null) {
            g.setColor(new Color(0xe7edf6));
            g.fillRoundRect(0, -10, dock.getWidth(), dock.getHeight(), 6, 6);
            for (int i = 0; i < ports.length; ++i) {
                Artwork.label(g, labels[i], 8, i * 20, 10, Color.DARK_GRAY, "left", false);
                if (p.getShowState() && p.getInstance() != null && p.isPortConnected(i)) values[i] = p.getPort(i);
            }
        }
        g.translate(screen.x, screen.y);
        g.scale(screen.width / width, screen.height / height);
        g.clipRect(0, 0, width, height);
        drawScreen(g, p, values);
    }

    void drawScreen(Graphics2D g, InstancePainter p, Value[] values) {
        g.setColor(Color.WHITE);
        g.fillRect(0, 0, width, height);
        for (JsonElement layer : layers) {
            paintLayer(g, layer.getAsJsonObject(), values, false);
        }
    }

    private Color color(JsonElement field, Value[] values) {
        if (field.isJsonObject()) {
            JsonObject choice = field.getAsJsonObject();
            field = choice.get(formula.number(choice.get("when"), values) != 0 ? "yes" : "no");
        }
        String css = field.getAsString();
        return "none".equalsIgnoreCase(css) ? null : Color.decode(css);
    }

    private void paintLayer(Graphics2D parent, JsonObject layer, Value[] values, boolean child) {
        Graphics2D g = (Graphics2D) parent.create();
        try {
            if (formula.optional(layer, "visible", values, 1) == 0) return;
            String kind = layer.get("kind").getAsString();
            g.translate(formula.number(layer.get("x"), values), formula.number(layer.get("y"), values));
            if ("group".equals(kind)) {
                if (!child) for (JsonElement item : layer.getAsJsonArray("children")) {
                    paintLayer(g, item.getAsJsonObject(), values, true);
                }
                return;
            }
            String anchor = text(layer, "anchor", "center");
            double opacity = formula.optional(layer, "opacity", values, 1);
            if (opacity < 0 || opacity > 1) return;
            g.setComposite(AlphaComposite.getInstance(AlphaComposite.SRC_OVER, (float) opacity));
            g.rotate(Math.toRadians(formula.optional(layer, "angle", values, 0)));
            boolean label = kind.equals("text");
            double w = label ? 0 : formula.number(layer.get("width"), values);
            double h = formula.number(layer.get(label ? "size" : "height"), values);
            if (!kind.equals("line") && (w < 0 || h < 0)) return;
            double x = anchor.equals("left") ? 0 : anchor.equals("right") ? -w : -w / 2;
            double y = anchor.equals("top") ? 0 : anchor.equals("bottom") ? -h : -h / 2;
            g.translate(x, y);
            boolean bold = !layer.has("bold") || layer.get("bold").getAsBoolean();
            switch (kind) {
                case "text":
                    Artwork.label(g, formula.caption(layer.get("content").getAsString(), values),
                        0, h / 2, h, color(layer.get("color"), values), anchor, bold);
                    break;
                case "image": bitmap(g, layer, values, w, h); break;
                case "rect": case "line": case "ellipse":
                    shape(g, layer, values, kind, w, h, bold);
                    break;
                default: throw new IllegalArgumentException("layer");
            }
        } catch (RuntimeException unavailable) {
            // Unknown input positions hide that layer only. Other layers
            // (including literal text) continue to use their own inputs.
        } finally {
            g.dispose();
        }
    }

    private void bitmap(Graphics2D g, JsonObject layer, Value[] values, double w, double h) {
        JsonElement source = layer.get("source");
        if (source.isJsonObject()) {
            JsonObject selection = source.getAsJsonObject();
            double index = formula.number(selection.get("index"), values);
            source = index == (long) index ? selection.getAsJsonObject("frames").get(Long.toString((long) index)) : null;
            if (source != null && source.isJsonNull()) return;
        }
        boolean flipX = layer.has("flipX") && layer.get("flipX").getAsBoolean();
        boolean flipY = layer.has("flipY") && layer.get("flipY").getAsBoolean();
        g.translate(flipX ? w : 0, flipY ? h : 0);
        g.scale(flipX ? -1 : 1, flipY ? -1 : 1);
        Artwork.bitmap(g, Artwork.image(spec, source == null ? null : source.getAsString()), w, h,
            text(layer, "fit", "contain"), layer.has("pixelated") && layer.get("pixelated").getAsBoolean());
    }

    private void shape(Graphics2D g, JsonObject layer, Value[] values, String kind, double w, double h, boolean bold) {
        boolean line = kind.equals("line");
        double thickness = formula.optional(layer, "thickness", values, 1);
        double radius = formula.optional(layer, "radius", values, 0);
        if (thickness < 0 || radius < 0) return;
        Shape shape = line ? new Line2D.Double(0, 0, w, h) : kind.equals("ellipse")
            ? new Ellipse2D.Double(0, 0, w, h) : new RoundRectangle2D.Double(0, 0, w, h, 2 * radius, 2 * radius);
        Color fill = line && layer.has("stroke") ? null : color(layer.get("fill"), values);
        if (!line && fill != null) {
            g.setColor(fill);
            g.fill(shape);
        }
        Color stroke = layer.has("stroke") ? color(layer.get("stroke"), values) : line ? fill : null;
        if (stroke != null && thickness > 0) {
            g.setColor(stroke);
            g.setStroke(new BasicStroke((float) thickness, BasicStroke.CAP_BUTT, BasicStroke.JOIN_MITER));
            g.draw(shape);
        }
        if (!layer.has("content") || (line ? w == 0 && h == 0 : w == 0 || h == 0)) return;
        String content = formula.caption(layer.get("content").getAsString(), values);
        if (content.isEmpty()) return;
        double span = line ? Math.hypot(w, h) : w;
        double size = line ? span / 5 : Math.min(w / 3, h / 2);
        double em = content.codePoints().mapToDouble(c -> c == 32 || c >= 48 && c <= 57 ? .65 : 1).sum();
        size = Math.max(1, Math.min(Math.round(size), Math.floor(.8 * span / em)));
        Color ink = layer.has("color") ? color(layer.get("color"), values) : Artwork.ink(line ? null : fill);
        Artwork.label(g, content, w / 2, h / 2, formula.optional(layer, "size", values, size), ink, "center", bold);
    }
}
