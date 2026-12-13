package com.cburch.logisim.file;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.WirePaint;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.ComponentDrawContext;
import com.cburch.logisim.data.Location;
import java.awt.Color;
import java.awt.Font;
import java.awt.Graphics;
import java.awt.RenderingHints;
import java.awt.font.TextLayout;
import java.awt.geom.Arc2D;
import java.awt.geom.QuadCurve2D;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The live picture of a run's view, recorded as vector ops
 * (RecordingGraphics2D) the way Logisim paints its canvas for the run's state:
 * not the print view, so wires take the colors of their values and
 * components show theirs. A frame carries only what changed since the last
 * frame sent, and everything on a full frame (a new instance shown):
 *
 * <pre>
 * {"wires": [[x1, y1, x2, y2, color], …],   each wire as CircuitWires.draw stroked it
 *  "dots": [[x, y, color], …],              each junction it filled
 *  "components": [[[id, …], [op, …]], …]}  identical drawings in component space
 * </pre>
 *
 * The ops are the editor's symbol ops; a live circuit answers connection
 * questions itself, so there is no "U".
 */
final class CircuitPaint {
    /** One frame's recording, taken under the session lock. */
    static final class Recorded {
        /** The ops of the wires and junctions, in root space. */
        final String wires;
        /** Each component's ops by id; null where its painting failed. */
        final String[] ids, ops;

        Recorded(String wires, String[] ids, String[] ops) {
            this.wires = wires;
            this.ids = ids;
            this.ops = ops;
        }
    }

    /** The picture sent last, by key. */
    private final Map<String, String> wires = new HashMap<>(), dots = new HashMap<>(), components = new HashMap<>();

    private static RecordingGraphics2D graphics(RecordingGraphics2D.Recording recording) {
        RecordingGraphics2D g = new RecordingGraphics2D(recording);
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        g.setColor(Color.BLACK);
        return g;
    }

    /** A font attribute as Logisim writes it: "family style size". */
    private static final Pattern FONT = Pattern.compile("val=\"([^\"<>]{1,80}? (?:plain|bold|italic|bolditalic) [0-9]{1,3})\"");

    /**
     * Records text in each font the project names, and a few curves. On a fresh
     * runtime the first painting spends about a third of a run's start opening
     * font files, measuring and outlining text and setting up curves; a run does
     * this beside its project load instead.
     */
    static void warmUp(byte[] project) {
        SymbolCache.warmUp();
        Set<Font> fonts = new LinkedHashSet<>();
        fonts.add(new Font("SansSerif", Font.PLAIN, 12));
        fonts.add(new Font("SansSerif", Font.BOLD, 12));
        // The first family the platform lacks has Java register every installed
        // font; some runtimes' default label font is "Sans Serif".
        fonts.add(new Font("Sans Serif", Font.PLAIN, 12));
        try {
            Matcher m = FONT.matcher(new String(project, StandardCharsets.UTF_8));
            while (m.find() && fonts.size() < 64) fonts.add(Font.decode(m.group(1)));
        } catch (Exception ignored) {
            // The defaults alone still help.
        }
        RecordingGraphics2D g = graphics(new RecordingGraphics2D.Recording());
        for (Font font : fonts) {
            g.setFont(font);
            g.drawString("Ag0 中", 0, 12);
            g.getFontMetrics().stringWidth("Ag0");
            TextLayout layout = new TextLayout("Ag0 中", font, g.getFontRenderContext());
            layout.getBounds();
            layout.draw(g, 0, 12);
        }
        g.draw(new QuadCurve2D.Double(0, 0, 4, 8, 8, 0));
        g.rotate(Math.PI / 2);
        g.fill(new Arc2D.Double(0, 0, 8, 8, 0, 90, Arc2D.PIE));
        g.dispose();
    }

    private static ComponentDrawContext context(CircuitSessionView view, CircuitState state, Graphics g) {
        ComponentDrawContext context = new ComponentDrawContext(null, view.circuit, state, g, g, false);
        context.setShowState(true);
        context.setShowColor(true);
        return context;
    }

    /** Records the view as the canvas paints it in `state`. */
    static Recorded record(CircuitSessionView view, CircuitState state) {
        return record(view, state, null, null);
    }

    static Recorded record(CircuitSessionView view, CircuitState state, SymbolCache symbols,
                           Map<String, String> values) {
        RecordingGraphics2D.Recording wires = new RecordingGraphics2D.Recording();
        RecordingGraphics2D g = graphics(wires);
        WirePaint.draw(view.circuit, context(view, state, g));
        g.dispose();
        String[] ids = new String[view.components.size()], ops = new String[ids.length];
        int i = 0;
        for (Map.Entry<String, Component> entry : view.components.entrySet()) {
            Component component = entry.getValue();
            ids[i] = entry.getKey();
            SymbolCache.Key key = symbols == null ? null : symbols.key(component, state, ids[i], values);
            if (key != null && (ops[i] = symbols.get(key)) != null) {
                i++;
                continue;
            }
            Location at = component.getLocation();
            RecordingGraphics2D.Recording recording = new RecordingGraphics2D.Recording();
            RecordingGraphics2D root = graphics(recording);
            root.translate(-at.getX(), -at.getY());
            // Circuit.draw paints each component on its own copy of the base graphics.
            Graphics own = root.create();
            try {
                ComponentDrawContext context = context(view, state, root);
                context.setGraphics(own);
                component.draw(context);
                ops[i] = recording.ops.toString();
                if (key != null) symbols.remember(key, ops[i]);
            } catch (RuntimeException | LinkageError error) {
                // One component that cannot paint its state does not stop the run's picture.
                ops[i] = null;
            }
            own.dispose();
            i++;
        }
        return new Recorded(wires.ops.toString(), ids, ops);
    }

    /**
     * The picture JSON of `now`: everything when {@code full}, otherwise what
     * changed since the last frame sent. `now` counts as sent.
     */
    String delta(Recorded now, boolean full) {
        if (full) {
            wires.clear();
            dots.clear();
            components.clear();
        }
        StringBuilder out = new StringBuilder(full ? 1 << 18 : 1 << 12);
        StringBuilder junctions = new StringBuilder(full ? 1 << 13 : 256);
        out.append("{\"wires\":[");
        String s = now.wires, color = "#000000";
        boolean wire = false, dot = false;
        for (int open = s.indexOf('['), end; open >= 0; open = s.indexOf('[', end + 1)) {
            end = close(s, open);
            if (s.charAt(open + 3) != '"') continue;
            switch (s.charAt(open + 2)) {
                case 'C':
                    color = s.substring(open + 6, end - 1);
                    break;
                case 'L': {
                    String key = s.substring(open + 5, end);
                    if (color.equals(wires.put(key, color))) break;
                    if (wire) out.append(',');
                    wire = true;
                    out.append('[').append(key).append(",\"").append(color).append("\"]");
                    break;
                }
                case 'o': {
                    String[] v = s.substring(open + 5, end).split(",");
                    StringBuilder key = new StringBuilder(16);
                    RecordingGraphics2D.num(key, Double.parseDouble(v[0]) + Double.parseDouble(v[2]) / 2);
                    key.append(',');
                    RecordingGraphics2D.num(key, Double.parseDouble(v[1]) + Double.parseDouble(v[3]) / 2);
                    String at = key.toString();
                    if (color.equals(dots.put(at, color))) break;
                    if (dot) junctions.append(',');
                    dot = true;
                    junctions.append('[').append(at).append(",\"").append(color).append("\"]");
                    break;
                }
                default:
                    break;
            }
        }
        // Most changed components reuse a handful of drawings. Group
        // exact op strings within this frame only. A subscriber can start on
        // any full frame without a second dictionary or a reset handshake.
        Map<String, ArrayList<String>> groups = new LinkedHashMap<>();
        for (int i = 0; i < now.ids.length; i++) {
            String ops = now.ops[i];
            if (ops == null || ops.equals(components.put(now.ids[i], ops))) continue;
            groups.computeIfAbsent(ops, ignored -> new ArrayList<>()).add(now.ids[i]);
        }
        out.append("],\"dots\":[").append(junctions).append("],\"components\":[");
        boolean first = true;
        for (Map.Entry<String, ArrayList<String>> group : groups.entrySet()) {
            if (!first) out.append(',');
            first = false;
            out.append("[[");
            ArrayList<String> ids = group.getValue();
            for (int i = 0; i < ids.size(); i++) {
                if (i > 0) out.append(',');
                RecordingGraphics2D.str(out, ids.get(i));
            }
            out.append("],[").append(group.getKey()).append("]]");
        }
        return out.append("]}").toString();
    }

    /** The index of the bracket that closes the op opening at `open`. */
    private static int close(String s, int open) {
        int depth = 0;
        boolean quoted = false;
        for (int i = open; i < s.length(); i++) {
            char c = s.charAt(i);
            if (quoted) {
                if (c == '\\') i++;
                else if (c == '"') quoted = false;
            } else if (c == '"') quoted = true;
            else if (c == '[') depth++;
            else if (c == ']' && --depth == 0) return i;
        }
        return s.length() - 1;
    }
}
