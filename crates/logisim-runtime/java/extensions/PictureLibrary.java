// Passive display for the standalone Logisim copy. Compiled separately from
// the editor bridge: the only dependency is the recipient's Logisim runtime.
package vibe.display;

import com.cburch.logisim.data.Attribute;
import com.cburch.logisim.data.Attributes;
import com.cburch.logisim.data.BitWidth;
import com.cburch.logisim.data.Bounds;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.InstanceFactory;
import com.cburch.logisim.instance.InstancePainter;
import com.cburch.logisim.instance.InstanceState;
import com.cburch.logisim.instance.Port;
import com.cburch.logisim.instance.StdAttr;
import com.cburch.logisim.tools.AddTool;
import com.cburch.logisim.tools.Library;
import com.cburch.logisim.tools.Tool;
import java.awt.Color;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.util.Base64;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.WeakHashMap;
import javax.imageio.ImageIO;

public final class PictureLibrary extends Library {
    private final List<Tool> tools = Collections.<Tool>singletonList(new AddTool(new Display()));
    @Override public String getName() { return "Vibe Displays"; }
    @Override public List<Tool> getTools() { return tools; }

    public static final class Display extends InstanceFactory {
        private static final Attribute<String> NAME = Attributes.forString("caption");
        private static final Attribute<String> IMAGE = Attributes.forString("png");
        private static final Attribute<String> BACK = Attributes.forString("background");
        private static final Attribute<Integer> SIZE = Attributes.forIntegerRange("size", 4, 160);
        private static final Attribute<Integer> X = Attributes.forInteger("originX");
        private static final Attribute<Integer> Y = Attributes.forInteger("originY");
        private static final Attribute<Integer> DX = Attributes.forInteger("stepX");
        private static final Attribute<Integer> DY = Attributes.forInteger("stepY");
        private final Map<String,BufferedImage> images = new WeakHashMap<>();

        public Display() {
            super("VibePicture");
            setAttributes(new Attribute<?>[]{StdAttr.WIDTH, NAME, IMAGE, BACK, SIZE, X, Y, DX, DY},
                    new Object[]{BitWidth.create(4), "", "", "", 40, 24, 24, 18, 9});
            setPorts(new Port[]{new Port(0, 0, Port.INPUT, StdAttr.WIDTH),
                    new Port(0, 10, Port.INPUT, StdAttr.WIDTH)});
            setOffsetBounds(Bounds.create(0, -58, 186, 114));
        }

        @Override public void propagate(InstanceState state) { }

        private static BufferedImage decode(String text) {
            if (text == null || text.isEmpty() || text.length() > 1048576) return null;
            try {
                byte[] bytes = Base64.getDecoder().decode(text);
                if (bytes.length < 33) return null;
                ByteBuffer header = ByteBuffer.wrap(bytes);
                if (header.getLong() != 0x89504e470d0a1a0aL || header.getInt() != 13
                        || header.getInt() != 0x49484452) return null;
                int w = header.getInt(), h = header.getInt();
                if (w < 1 || h < 1 || w > 2048 || h > 2048) return null;
                return ImageIO.read(new ByteArrayInputStream(bytes));
            } catch (IOException | RuntimeException invalid) {
                return null;
            }
        }

        private synchronized BufferedImage image(String text) {
            if (!images.containsKey(text)) images.put(text, decode(text));
            return images.get(text);
        }

        private static Long axis(InstancePainter p, int index, int origin, int step) {
            if (!p.getShowState() || p.getInstance() == null || !p.isPortConnected(index)) return (long) origin;
            Value bits = p.getPort(index);
            if (bits == null || !bits.isFullyDefined()) return null;
            return origin + Integer.toUnsignedLong(bits.toIntValue()) * step;
        }

        private static void draw(Graphics2D g, BufferedImage img, double x, double y, double scale) {
            int w = Math.max(1, (int)Math.round(img.getWidth() * scale));
            int h = Math.max(1, (int)Math.round(img.getHeight() * scale));
            g.drawImage(img, (int)Math.round(x - w / 2.0), (int)Math.round(y - h / 2.0), w, h, null);
        }

        @Override public void paintInstance(InstancePainter p) {
            Graphics2D g = (Graphics2D)p.getGraphics().create();
            try {
                g.translate(p.getLocation().getX(), p.getLocation().getY());
                g.setColor(Color.WHITE);
                g.fillRoundRect(2, -44, 183, 98, 10, 10);
                g.setColor(new Color(0x222d41));
                g.drawRoundRect(2, -44, 183, 98, 10, 10);
                g.setFont(g.getFont().deriveFont(10f));
                String name = p.getAttributeValue(NAME);
                if (name.length() > 16) name = name.substring(0,15) + "…";
                g.drawString(name, 94 - g.getFontMetrics().stringWidth(name)/2, -48);
                g.drawLine(0, 0, 6, 0);
                g.drawLine(0, 10, 6, 10);
                g.drawString("X", 9, 3);
                g.drawString("Y", 9, 13);
                g.translate(22, -40);
                g.scale(.5, .5);
                g.clipRect(0, 0, 320, 180);
                g.setColor(new Color(0xf0f4fa));
                g.fillRect(0, 0, 320, 180);
                g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BILINEAR);
                BufferedImage back = image(p.getAttributeValue(BACK));
                if (back != null) draw(g, back, 160, 90, Math.max(320.0/back.getWidth(), 180.0/back.getHeight()));
                BufferedImage sprite = image(p.getAttributeValue(IMAGE));
                Long x = axis(p, 0, p.getAttributeValue(X), p.getAttributeValue(DX));
                Long y = axis(p, 1, p.getAttributeValue(Y), p.getAttributeValue(DY));
                String message = sprite == null ? "No image" : x == null || y == null ? "?"
                        : x < 0 || x > 320 || y < 0 || y > 180 ? "Outside display" : null;
                if (message == null) {
                    draw(g, sprite, x, y, (double)p.getAttributeValue(SIZE) / Math.max(sprite.getWidth(),sprite.getHeight()));
                } else {
                    g.setColor(Color.DARK_GRAY);
                    g.setFont(g.getFont().deriveFont(18f));
                    g.drawString(message, 160 - g.getFontMetrics().stringWidth(message)/2, 96);
                }
            } finally {
                g.dispose();
            }
            p.drawPorts();
        }
    }
}
