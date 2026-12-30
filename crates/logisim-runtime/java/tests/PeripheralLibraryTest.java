// Compile with the stock Logisim-ITA JAR and the standalone peripheral classes.
// Run with -Djava.awt.headless=true. No desktop or workbench is required.
package vibe.peripherals;

import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.BitWidth;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.tools.AddTool;
import com.cburch.logisim.tools.Tool;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.Base64;
import javax.imageio.ImageIO;

public final class PeripheralLibraryTest {
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static Component component(String name, String json) {
        for (Tool tool : new PeripheralLibrary().getTools()) {
            if (!tool.getName().equals(name)) continue;
            AddTool add = (AddTool) tool;
            AttributeSet attrs = add.getFactory().createAttributeSet();
            attrs.setValue(PeripheralLibrary.SPEC, json);
            return add.getFactory().createComponent(Location.create(500, 200), attrs);
        }
        throw new AssertionError(name);
    }

    private static void ports(Component c, boolean input, int pitch, int... widths) {
        check(c.getEnds().size() == widths.length, "port count");
        for (int i = 0; i < widths.length; i++) {
            EndData end = c.getEnd(i);
            check(end.isInput() == input && end.isOutput() != input, "direction " + i);
            check(end.getWidth().getWidth() == widths[i], "width " + i);
            check(end.getLocation().equals(Location.create(500, 200 + pitch * i)), "location " + i);
        }
    }

    private static void topology() {
        Component panel = component("VibePanel", "{version:1,update:'live',size:[320,180],"
            + "inputs:[{name:'Mark',width:1},{name:'X',width:9},{name:'Y',width:8}],layers:[]}");
        ports(panel, true, 20, 1, 9, 8);
        Panel model = (Panel) Inputs.device(panel);
        check(model.screen.x == 50 && model.screen.y == -28 && model.screen.width == 170, "default layout");
        Component button = component("VibeButton", "{version:1,label:'A',color:'#002266',"
            + "width:100,height:60,radius:0.3,key:'KeyA'}");
        ports(button, false, 0, 1);
        Component mouse = component("VibeMouse", "{version:1,role:'x',widthX:32,widthY:8,"
            + "minX:4294967295,maxX:0,minY:-128,maxY:127}");
        ports(mouse, false, 30, 32, 8, 5, 1);
        Inputs.Mouse device = (Inputs.Mouse) Inputs.device(mouse);
        Inputs.Sample start = device.at(device.target(null, mouse.getLocation()), -1, -1, 0);
        check(start.x == 4294967295L && start.y == -128 && start.valid, "reversed and signed");
        check(Inputs.Mouse.coordinate(160, 320, 0, 319) == 160, "quantization");
        check(Inputs.Mouse.coordinate(350, 320, 0, 319) == 319, "clamp");
        check(Inputs.Mouse.coordinate(.5, 1, 10, -9) == 0, "descending axis");
        check(InputSurface.physicalButton(6, true) == 4 && InputSurface.physicalButton(7, true) == 5,
            "X11 side buttons");
        check(InputSurface.physicalButton(4, true) == 0 && InputSurface.physicalButton(5, true) == 0,
            "horizontal scroll");
        check(InputSurface.physicalButton(4, false) == 4 && InputSurface.physicalButton(5, false) == 5,
            "AWT side buttons");
    }

    private static void formulas() {
        Formula f = new Formula();
        f.add("word", 0, 32);
        f.add("选", 1, 4);
        Value[] samples = {Value.createKnown(BitWidth.create(32), -3),
            Value.create(new Value[] {Value.FALSE, Value.TRUE, Value.UNKNOWN, Value.ERROR})};
        String source = "{{{word:s03d}}} {word:8X} {word} {选[1:0]:04b} {选} {选[1]? \"开\" : \"关\"}";
        String result = f.caption(source, samples);
        check(result.equals("{-003} FFFFFFFD 4294967293 0010 — 开"), "format: " + result);
        check(f.caption("{选[1] ? 4 * (3 + 2) : 1/0} {0 && 选} {1 || 选}", samples)
            .equals("20 0 1"), "short circuit");
        samples[0] = Value.createKnown(BitWidth.create(32), 0);
        check(f.caption(source, samples).startsWith("{000} 00000000 0 "), "fresh sample");
        check(f.caption("{word[12:4]:03x} {1/0}", samples).equals("000 —"), "slice and divide");
    }

    private static void images() throws Exception {
        BufferedImage image = new BufferedImage(4, 3, BufferedImage.TYPE_INT_RGB);
        image.setRGB(1, 1, 0xffbb2355);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(image, "png", out);
        JsonObject spec = JsonParser.parseString("{inlinePng:{}}").getAsJsonObject();
        JsonObject png = spec.getAsJsonObject("inlinePng");
        png.addProperty("a", Base64.getEncoder().encodeToString(out.toByteArray()));
        png.addProperty("b", Base64.getEncoder().encodeToString(out.toByteArray()));
        BufferedImage decoded = Artwork.image(spec, "a");
        check(decoded.getRGB(1, 1) == 0xffbb2355 && decoded == Artwork.image(spec, "b"), "share image");
        byte[] invalid = out.toByteArray();
        ByteBuffer.wrap(invalid).putInt(16, 8193);
        png.addProperty("bad", Base64.getEncoder().encodeToString(invalid));
        check(Artwork.image(spec, "bad") == null && Artwork.image(spec, "missing") == null, "decode limits");
    }

    public static void main(String[] args) throws Exception {
        topology();
        formulas();
        images();
        System.out.println("Peripheral topology, pointer mapping, expressions and bitmap checks passed.");
    }
}
