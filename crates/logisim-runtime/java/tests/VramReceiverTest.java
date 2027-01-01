// Compile with the native bridge and the selected Logisim JAR.
// Run headless with the matching source version as the first argument.
package com.cburch.logisim.file;

import com.cburch.logisim.circuit.Circuit;
import com.cburch.logisim.circuit.SubcircuitFactory;
import com.cburch.logisim.comp.Component;
import java.io.ByteArrayInputStream;
import static java.nio.charset.StandardCharsets.UTF_8;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;

public final class VramReceiverTest {
    private static final String CARRIER = "VibeDisplay_10_8_1_1_1";
    private static final String DISPLAYS = """
        <display circuit="board" factory="%1$s" x="500" y="200" widths="10,8,1,1,1" trigger="-1"
            vram="pixel" cols="32" rows="32" bits="8"/>
        <display circuit="board" factory="%1$s" x="500" y="400" widths="10,8,1,1,1" trigger="-1"
            vram="text" cols="40" rows="25" bits="8"/>
        <display circuit="board" factory="%1$s" x="500" y="600" widths="10,8,1,1,1" trigger="-1"/>
        """.formatted(CARRIER);

    private static String project(String version) {
        StringBuilder ports = new StringBuilder(), pins = new StringBuilder();
        int[] widths = {10, 8, 1, 1, 1};
        for (int i = 0; i < widths.length; i++) {
            int y = 80 + 40 * i;
            ports.append("<circ-port pin='140,%d' x='96' y='%d' width='8' height='8'/>".formatted(y, 96 + 20 * i));
            pins.append("""
                <comp name="Pin" lib="0" loc="(140,%d)"><a name="label" val="D%d"/>
                  <a name="width" val="%d"/></comp>""".formatted(y, i, widths[i]));
        }
        return """
            <project source="%s" version="1.0">
              <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/><lib desc="#I/O" name="5"/>
              <main name="main"/>
              <circuit name="main">
                <comp name="board" loc="(300,100)"/><comp name="board" loc="(300,300)"/>
              </circuit>
              <circuit name="board">
                <comp name="%s" loc="(500,200)"/><comp name="%s" loc="(500,400)"/><comp name="%s" loc="(500,600)"/>
                <comp name="Register" lib="4" loc="(400,220)"><a name="width" val="8"/></comp>
                <comp name="Button" lib="5" loc="(450,240)"/>
                <comp name="Button" lib="5" loc="(450,280)"/>
                <comp name="Clock" lib="0" loc="(300,260)"/>
                <comp name="Constant" lib="0" loc="(300,220)"><a name="width" val="8"/><a name="value" val="0xa5"/></comp>
                <comp name="Constant" lib="0" loc="(450,200)"><a name="width" val="10"/><a name="value" val="0x21"/></comp>
                <comp name="Constant" lib="0" loc="(450,400)"><a name="width" val="10"/><a name="value" val="0x3e7"/></comp>
                <comp name="Constant" lib="0" loc="(450,420)"><a name="width" val="8"/><a name="value" val="0x41"/></comp>
                <comp name="Constant" lib="0" loc="(450,440)"/>
                <wire from="(300,220)" to="(370,220)"/><wire from="(400,220)" to="(500,220)"/>
                <wire from="(450,200)" to="(500,200)"/><wire from="(450,240)" to="(500,240)"/>
                <wire from="(450,280)" to="(500,280)"/>
                <wire from="(300,260)" to="(380,260)"/><wire from="(380,260)" to="(500,260)"/>
                <wire from="(380,240)" to="(380,260)"/><wire from="(380,260)" to="(380,460)"/>
                <wire from="(380,460)" to="(500,460)"/>
                <wire from="(450,400)" to="(500,400)"/><wire from="(450,420)" to="(500,420)"/>
                <wire from="(450,440)" to="(500,440)"/>
              </circuit>
              <circuit name="%s">
                <appear><rect x="100" y="40" width="220" height="160" fill="none" stroke="#000000"/>%s
                  <circ-anchor x="97" y="97" width="6" height="6" facing="east"/></appear>%s
              </circuit>
            </project>""".formatted(version, CARRIER, CARRIER, CARRIER, CARRIER, ports, pins);
    }

    private static Element parse(String text) throws Exception {
        return DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(new ByteArrayInputStream(text.getBytes(UTF_8))).getDocumentElement();
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private final LoadedProject owner;
    private final CircuitExperiment run;

    private VramReceiverTest(String version) throws Exception {
        owner = new LoadedProject("video", "1", parse("""
            <load name="test.circ"><circuit name="main" components="a b"/>
              <circuit name="board" components="pixel text panel reg we clr clk data addr last code on"/></load>"""),
            project(version).getBytes(UTF_8));
        Circuit board = owner.file.getCircuit("board");
        Component original = owner.ids.sheet(board).component("pixel");
        int count = board.getNonWires().size();
        run = new CircuitExperiment(owner, parse("<experiment op='start' circuit='main'>" + DISPLAYS + """
            <drive component="we"><instance id="a"/></drive><drive component="clr"><instance id="a"/></drive>
            <probe component="reg" port="0"><instance id="a"/></probe>
            <probe component="pixel" port="3"><instance id="a"/></probe></experiment>"""));
        Component next = owner.ids.sheet(board).component("pixel");
        check(board.getNonWires().size() == count && board.getNonWires().contains(next), "no extra junctions");
        check(next.getFactory() instanceof SubcircuitFactory && CARRIER.equals(next.getFactory().getName())
            && original.getBounds().equals(next.getBounds()) && original.getEnds().equals(next.getEnds()), "native drawing");
    }

    private String execute(String command) throws Exception {
        return new String(run.execute(owner, parse(command)), UTF_8);
    }

    private void expect(String command, String expected) throws Exception {
        String actual = execute(command);
        check(expected.equals(actual), command + " -> " + actual);
    }

    private void read(int tick, String instance, String component, String hex) throws Exception {
        String actual = execute("""
            <experiment op="device" kind="vram" component="%s"><instance id="%s"/></experiment>"""
            .formatted(component, instance));
        check((tick + " vram " + hex).equals(actual), component + " at " + tick + " on " + instance
            + " -> " + actual.substring(0, Math.min(80, actual.length())));
    }

    private void checkEdges() throws Exception {
        String black = "00".repeat(1024);
        String written = "00".repeat(33) + "a5" + "00".repeat(990);
        read(0, "a", "pixel", black);
        read(0, "a", "text", "00".repeat(1000));
        expect("<experiment op='device' kind='display' component='pixel'><instance id='a'/></experiment>", "0 unsupported");
        expect("<experiment op='device' kind='vram' component='panel'><instance id='b'/></experiment>", "0 unsupported");
        expect("<experiment op='device' kind='display' component='panel'><instance id='b'/></experiment>", "0 display - - - - -");
        expect("<experiment op='set'><set index='0' value='1'/></experiment>", "0 false 00000000 0 true");
        // Data is the output of a register on the same clock. Sampling the
        // final stable values instead of the rising edge writes a5 too soon.
        expect("<experiment op='tick' count='1'/>", "1 false 10100101 1 true");
        read(1, "a", "pixel", black);
        read(1, "a", "text", "00".repeat(999) + "41");
        expect("<experiment op='tick' count='2'/>", "3 false 10100101 1 true");
        read(3, "a", "pixel", written);
        read(3, "b", "pixel", black);
        expect("<experiment op='set'><set index='1' value='1'/></experiment>", "3 false 10100101 1 true");
        read(3, "a", "pixel", black);
        expect("<experiment op='set'><set index='1' value='0'/></experiment>", "3 false 10100101 1 true");
        read(3, "a", "pixel", black);
        expect("<experiment op='tick' count='2'/>", "5 false 10100101 1 true");
        read(5, "a", "pixel", written);
        expect("<experiment op='reset'/>", "0 false 00000000 0 true");
        read(0, "a", "pixel", black);
        read(0, "a", "text", "00".repeat(1000));
    }

    public static void main(String[] args) throws Exception {
        VramReceiverTest test = new VramReceiverTest(args[0]);
        try {
            test.checkEdges();
        } finally {
            test.run.release();
        }
        System.out.println("Native video memory checks passed on " + args[0]);
    }
}
