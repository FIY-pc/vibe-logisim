package vibe.peripherals;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.Graphics2D;
import java.awt.RenderingHints;
import java.awt.geom.AffineTransform;
import java.awt.geom.Rectangle2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.lang.ref.SoftReference;
import java.nio.ByteBuffer;
import java.util.Base64;
import java.util.Map;
import java.util.WeakHashMap;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageInputStream;

/** Only the embedded PNG bytes are usable. Never resolve an author path or URL. */
final class Artwork {
    private static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final Map<String, SoftReference<BufferedImage>> decoded = new WeakHashMap<>();

    private static BufferedImage read(String data) {
        if (data.length() > (MAX_BYTES + 2) / 3 * 4) return null;
        try {
            byte[] bytes = Base64.getDecoder().decode(data);
            if (bytes.length < 33 || bytes.length > MAX_BYTES) return null;
            ByteBuffer header = ByteBuffer.wrap(bytes);
            if (header.getLong() != 0x89504e470d0a1a0aL || header.getInt() != 13
                    || header.getInt() != 0x49484452) return null;
            int width = header.getInt(), height = header.getInt();
            if (width < 1 || height < 1 || width > 8192 || height > 8192
                    || (long) width * height > 16777216) return null;
            return ImageIO.read(new MemoryCacheImageInputStream(new ByteArrayInputStream(bytes)));
        } catch (IOException | RuntimeException invalid) {
            return null;
        }
    }

    static synchronized BufferedImage image(JsonObject spec, String key) {
        if (key == null || !spec.has("inlinePng") || !spec.get("inlinePng").isJsonObject()) return null;
        JsonElement value = spec.getAsJsonObject("inlinePng").get(key);
        if (value == null || !value.isJsonPrimitive()) return null;
        String data = value.getAsString();
        SoftReference<BufferedImage> ref = decoded.get(data);
        if (ref == null && decoded.containsKey(data)) return null;
        BufferedImage result = ref == null ? null : ref.get();
        if (result == null) {
            result = read(data);
            decoded.put(data, result == null ? null : new SoftReference<>(result));
        }
        return result;
    }

    static void bitmap(Graphics2D g, BufferedImage image, double width, double height,
                       String fit, boolean pixelated) {
        if (width <= 0 || height <= 0) return;
        g.clip(new Rectangle2D.Double(0, 0, width, height));
        if (image == null) {
            g.setColor(new Color(0xf7f2e7));
            g.fill(new Rectangle2D.Double(0, 0, width, height));
            g.setColor(new Color(0xae7434));
            g.drawLine(0, 0, (int) width, (int) height);
            g.drawLine((int) width, 0, 0, (int) height);
            return;
        }
        double sx = width / image.getWidth(), sy = height / image.getHeight();
        if (!"stretch".equals(fit)) sx = sy = "cover".equals(fit) ? Math.max(sx, sy) : Math.min(sx, sy);
        AffineTransform transform = AffineTransform.getTranslateInstance(
            (width - image.getWidth() * sx) / 2, (height - image.getHeight() * sy) / 2);
        transform.scale(sx, sy);
        g.setRenderingHint(RenderingHints.KEY_INTERPOLATION,
            pixelated ? RenderingHints.VALUE_INTERPOLATION_NEAREST_NEIGHBOR
                      : RenderingHints.VALUE_INTERPOLATION_BILINEAR);
        g.drawImage(image, transform, null);
    }

    private static double linear(int component) {
        double c = component / 255.0;
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }

    static Color ink(Color fill) {
        if (fill == null) return Color.BLACK;
        double light = .2126 * linear(fill.getRed()) + .7152 * linear(fill.getGreen()) + .0722 * linear(fill.getBlue());
        return light > .179 ? Color.BLACK : Color.WHITE;
    }

    static void label(Graphics2D g, String text, double x, double y, double size,
                      Color color, String anchor, boolean bold) {
        if (text.isEmpty() || color == null || size <= 0 || size > 65535) return;
        g.setColor(color);
        g.setFont(new Font(Font.SANS_SERIF, bold ? Font.BOLD : Font.PLAIN, 1).deriveFont((float) size));
        FontMetrics metrics = g.getFontMetrics();
        double fraction = "left".equals(anchor) ? 0 : "right".equals(anchor) ? 1 : .5;
        g.drawString(text, (float) (x - fraction * metrics.stringWidth(text)),
                     (float) (y + (metrics.getAscent() - metrics.getDescent()) / 2.0));
    }
}
