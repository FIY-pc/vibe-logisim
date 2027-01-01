package vibe.peripherals;

import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.InstancePainter;
import com.cburch.logisim.instance.InstanceState;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.util.Map;
import java.util.WeakHashMap;

import static vibe.peripherals.PeripheralLibrary.integer;

/** Uses the panel's own screen placement, connector and mouse hit area. */
final class VramPanel extends Panel {
    private static final String[] NAMES = {"Addr", "Data", "WE", "Clk", "Clr"};
    private static final int[] VGA = {
        0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa,
        0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff
    };
    private final Vram memory;
    private final Map<Vram.Memory, Picture> pictures = new WeakHashMap<>();

    VramPanel(JsonObject spec) {
        super(spec);
        JsonObject format = spec.getAsJsonObject("vram");
        memory = new Vram(format.get("kind").getAsString(), integer(format, "width", 1, 128),
            integer(format, "height", 1, 96), integer(format, "bits", 1, 16));
        JsonArray inputs = spec.getAsJsonArray("inputs");
        int scale = memory.cols == 32 ? 5 : memory.cols == 64 ? 3 : 2;
        if (inputs.size() != NAMES.length || spec.getAsJsonArray("layers").size() != 0
                || width != memory.cols * (memory.text ? 8 : scale)
                || height != memory.rows * (memory.text ? 16 : scale))
            throw new IllegalArgumentException("Invalid screen definition");
        for (int i = 0; i < NAMES.length; i++) {
            JsonObject input = inputs.get(i).getAsJsonObject();
            if (!NAMES[i].equals(input.get("name").getAsString()) || memory.width(i) != integer(input, "width", 1, 32))
                throw new IllegalArgumentException("Invalid screen input");
        }
    }

    @Override void propagate(InstanceState state) {
        Vram.Memory data = (Vram.Memory) state.getData();
        if (data == null) {
            data = new Vram.Memory();
            state.setData(data);
        }
        if (memory.propagate(state, data)) state.fireInvalidated();
    }

    @Override synchronized void drawScreen(Graphics2D g, InstancePainter painter, Value[] values) {
        Vram.Memory data = painter.getShowState() && painter.getInstance() != null ? (Vram.Memory) painter.getData() : null;
        if (data == null) {
            g.setColor(Color.BLACK);
            g.fillRect(0, 0, width, height);
            return;
        }
        Picture picture = pictures.computeIfAbsent(data, key -> new Picture());
        picture.update(memory.frame(data));
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR);
        g.drawImage(picture.image, 0, 0, width, height, null);
    }

    private static int channel(int value, int max) {
        return ((value & max) * 255 + max / 2) / max;
    }

    private int rgb(int pixel) {
        switch (memory.bits) {
            case 1: return pixel == 0 ? 0 : 0xffffff;
            case 4: return VGA[pixel];
            case 8: return channel(pixel >>> 5, 7) << 16 | channel(pixel >>> 2, 7) << 8 | channel(pixel, 3);
            default: return channel(pixel >>> 11, 31) << 16 | channel(pixel >>> 5, 63) << 8 | channel(pixel, 31);
        }
    }

    // Native font rasterizers may smooth glyphs even with antialiasing off.
    // Cache one-bit glyphs and apply only the two colors of each cell.
    private static final class Glyphs {
        static final boolean[][] MASKS = render();

        private static boolean[][] render() {
            boolean[][] masks = new boolean[127][8 * 16];
            BufferedImage glyph = new BufferedImage(8, 16, BufferedImage.TYPE_INT_RGB);
            Graphics2D g = glyph.createGraphics();
            try {
                g.setFont(new Font(Font.MONOSPACED, Font.PLAIN, 13));
                g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_OFF);
                FontMetrics metrics = g.getFontMetrics();
                int baseline = (16 - metrics.getHeight()) / 2 + metrics.getAscent();
                for (int code = 33; code < masks.length; code++) {
                    g.setColor(Color.BLACK);
                    g.fillRect(0, 0, 8, 16);
                    g.setColor(Color.WHITE);
                    g.drawString(Character.toString((char) code), (8 - metrics.charWidth(code)) / 2, baseline);
                    for (int i = 0; i < masks[code].length; i++)
                        masks[code][i] = (glyph.getRGB(i % 8, i / 8) & 255) >= 128;
                }
            } finally {
                g.dispose();
            }
            return masks;
        }
    }

    // Each state owns a raster. Repaint only changed words, and never hold
    // a live state in a cache value after its circuit has been reset.
    private final class Picture {
        final BufferedImage image = new BufferedImage(memory.text ? width : memory.cols,
            memory.text ? height : memory.rows, BufferedImage.TYPE_INT_RGB);
        final int[] cell = memory.text ? new int[8 * 16] : null;
        Vram.Frame last;

        void update(Vram.Frame frame) {
            if (last == frame) return;
            if (memory.text) {
                for (int i = 0; i < memory.cols * memory.rows; i++) {
                    int word = frame.word(i);
                    if (last != null && word == last.word(i)) continue;
                    int background = VGA[word >>> 12];
                    int foreground = VGA[memory.bits == 8 ? 7 : word >>> 8 & 15];
                    int code = word & 255;
                    boolean[] mask = Glyphs.MASKS[code < Glyphs.MASKS.length ? code : 0];
                    for (int p = 0; p < cell.length; p++) cell[p] = mask[p] ? foreground : background;
                    image.setRGB((i % memory.cols) * 8, (i / memory.cols) * 16, 8, 16, cell, 0, 8);
                }
            } else {
                for (int i = 0; i < memory.cols * memory.rows; i++) {
                    int word = frame.word(i);
                    if (last == null || word != last.word(i))
                        image.setRGB(i % memory.cols, i / memory.cols, rgb(word));
                }
            }
            last = frame;
        }
    }
}
