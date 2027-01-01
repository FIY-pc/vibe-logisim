// Compile with the stock Logisim-ITA JAR and the standalone peripheral classes.
// Run with -Djava.awt.headless=true. No desktop or workbench is required.
package vibe.peripherals;

import com.cburch.logisim.circuit.Circuit;
import com.cburch.logisim.circuit.CircuitMutation;
import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.Wire;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.ComponentDrawContext;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.BitWidth;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.file.Loader;
import com.cburch.logisim.file.LogisimFile;
import com.cburch.logisim.instance.StdAttr;
import com.cburch.logisim.proj.Project;
import com.cburch.logisim.std.wiring.Pin;
import com.cburch.logisim.tools.AddTool;
import com.cburch.logisim.tools.Tool;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.awt.Graphics2D;
import java.awt.geom.Rectangle2D;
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

    private static String video(boolean text, int columns, int rows, int bits) {
        int address = Integer.SIZE - Integer.numberOfLeadingZeros(columns * rows - 1);
        int scale = columns == 32 ? 5 : columns == 64 ? 3 : 2;
        int width = columns * (text ? 8 : scale), height = rows * (text ? 16 : scale);
        return "{version:1,update:'live',screenId:'monitor',size:[" + width + "," + height + "],"
            + "screen:{x:80,y:-100,extent:" + 2 * Math.max(width, height) + "},"
            + "vram:{kind:'" + (text ? "text" : "pixel") + "',width:" + columns + ",height:" + rows
            + ",bits:" + bits + "},inputs:[{name:'Addr',width:" + address + "},{name:'Data',width:" + bits
            + "},{name:'WE',width:1},{name:'Clk',width:1},{name:'Clr',width:1}],layers:[]}";
    }

    private static final class Monitor {
        final Component screen;
        final Component[] pins = new Component[5];
        final CircuitState state;

        Monitor(boolean text, int bits) {
            screen = component("VibeVram", video(text, text ? 40 : 32, text ? 25 : 32, bits));
            LogisimFile file = LogisimFile.createNew(new Loader(null));
            Circuit circuit = file.getMainCircuit();
            CircuitMutation mutation = new CircuitMutation(circuit);
            mutation.add(screen);
            for (int i = 0; i < pins.length; i++) {
                AttributeSet attrs = Pin.FACTORY.createAttributeSet();
                attrs.setValue(StdAttr.WIDTH, screen.getEnd(i).getWidth());
                attrs.setValue(Pin.ATTR_TRISTATE, true);
                pins[i] = Pin.FACTORY.createComponent(Location.create(400, 200 + 20 * i), attrs);
                mutation.add(pins[i]);
                mutation.add(Wire.create(pins[i].getLocation(), screen.getEnd(i).getLocation()));
            }
            mutation.execute(null);
            Project project = new Project(file);
            project.getSimulator().shutDown();
            state = new CircuitState(project, circuit);
            drive(0, 0, 1, 0, 0);
        }

        void drive(int... words) {
            for (int i = 0; i < words.length; i++) {
                Component pin = pins[i];
                BitWidth width = pin.getEnd(0).getWidth();
                Value value = words[i] < 0 ? Value.createUnknown(width) : Value.createKnown(width, words[i]);
                Pin.FACTORY.setValue(state.getInstanceState(pin), value);
                state.markComponentAsDirty(pin);
            }
            state.getPropagator().propagate();
        }

        void write(int address, int data) {
            drive(address, data, 1, 0, 0);
            drive(address, data, 1, 1, 0);
        }

        BufferedImage paint() {
            BufferedImage image = new BufferedImage(32, 32, BufferedImage.TYPE_INT_ARGB);
            Graphics2D g = image.createGraphics();
            try {
                g.translate(-580, -100);
                screen.draw(new ComponentDrawContext(null, state.getCircuit(), state, g, g));
            } finally {
                g.dispose();
            }
            return image;
        }

        void pixel(int expected) {
            int actual = paint().getRGB(5, 5);
            check(actual == (0xff000000 | expected), "screen pixel " + Integer.toHexString(actual));
        }
    }

    private static void videoMemory() {
        for (int[] size : new int[][]{{32, 32, 10}, {64, 64, 12}, {128, 64, 13}, {128, 96, 14},
                {32, 16, 9}, {40, 25, 10}, {80, 25, 11}}) {
            boolean text = size[1] < 32;
            for (int bits : new int[]{1, 4, 8, 16}) {
                if (text && bits < 8) continue;
                ports(component("VibeVram", video(text, size[0], size[1], bits)), true, 20, size[2], bits, 1, 1, 1);
            }
        }
        ports(component("VibeVram", video(false, 32, 32, 8).replace("'WE'", "'Other'")), true, 20);
        Monitor pixels = new Monitor(false, 8);
        Inputs.Mouse mouse = (Inputs.Mouse) Inputs.device(component("VibeMouse",
            "{version:1,widthX:8,widthY:8,attachment:{screenId:'monitor',x:5,y:10,width:35,height:25}}"));
        Rectangle2D target = mouse.target(pixels.state.getCircuit(), Location.create(0, 0));
        check(target.equals(new Rectangle2D.Double(590, 120, 70, 50)), "scaled video mouse crop " + target);
        pixels.pixel(0);
        pixels.write(0, 0xe0);
        pixels.pixel(0xff0000);
        pixels.drive(0, 0x1c, 1, 1, 0);
        pixels.pixel(0xff0000);
        // Unknown clock, address, data, enable and connected clear never write.
        for (int i = 0; i < 5; i++) {
            pixels.drive(0, 3, 1, 0, 0);
            int[] command = {0, 3, 1, 1, 0};
            command[i] = -1;
            pixels.drive(command);
            pixels.drive(0, 3, 1, 1, 0);
            pixels.pixel(0xff0000);
        }
        pixels.drive(0, 3, 1, 1, 1);
        pixels.pixel(0);
        pixels.write(0, 0x25);
        pixels.pixel(0x242455);
        for (int[] mode : new int[][]{{1, 1, 0xffffff}, {4, 6, 0xaa5500}, {16, 0x07e0, 0x00ff00}}) {
            Monitor screen = new Monitor(false, mode[0]);
            screen.write(0, mode[1]);
            screen.pixel(mode[2]);
        }
        for (int bits : new int[]{8, 16}) {
            Monitor text = new Monitor(true, bits);
            text.write(0, bits == 8 ? 0x41 : 0x1e41);
            text.write(1000, 0);
            int foreground = bits == 8 ? 0xffaaaaaa : 0xffffff55;
            int background = bits == 8 ? 0xff000000 : 0xff0000aa;
            BufferedImage image = text.paint();
            int ink = 0;
            for (int y = 0; y < 32; y++) for (int x = 0; x < 16; x++) {
                int color = image.getRGB(x, y);
                if (color == foreground) ink++;
                else check(color == background, "text background");
            }
            check(ink > 0 && image.getRGB(16, 0) == 0xff000000, "text glyph and cell width");
            text.write(0, bits == 8 ? 0x7f : 0x4fff);
            text.pixel(bits == 8 ? 0 : 0xaa0000);
        }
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
        videoMemory();
        formulas();
        images();
        System.out.println("Peripheral topology, video memory, pointer mapping, expressions and bitmap checks passed.");
    }
}
