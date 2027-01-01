// Compile with the native bridge and the selected Logisim JAR.
// Run headless with the matching source version as the first argument.
package com.cburch.logisim.file;

import com.cburch.logisim.circuit.MouseSource;
import java.io.*;
import static java.nio.charset.StandardCharsets.UTF_8;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.*;

public final class MouseSourceTest {
    private static final String SOURCES = """
        <mouse-source circuit="main" x="100" y="100" widthX="32" widthY="8"/>
        <mouse-source circuit="pad" x="100" y="100" widthX="32" widthY="8"/>""";
    private static final String TERMINALS = """
        <comp name="Constant" lib="0" loc="(100,100)"><a name="value" val="0x0"/><a name="width" val="32"/>
          <a name="vibeMouse">{"version":2,"role":"x"}</a></comp>
        <comp name="Constant" lib="0" loc="(100,130)"><a name="value" val="0x0"/><a name="width" val="8"/>
          <a name="vibeMouse">{"version":2,"role":"y"}</a></comp>
        <comp name="Constant" lib="0" loc="(100,160)"><a name="value" val="0x0"/><a name="width" val="5"/>
          <a name="vibeMouse">{"version":2,"role":"buttons"}</a></comp>
        <comp name="Constant" lib="0" loc="(100,190)"><a name="value" val="0x0"/>
          <a name="vibeMouse">{"version":2,"role":"valid"}</a></comp>""";
    private static final String PARTS = """
        <component id="x" factory="Constant" x="100" y="100"/>
        <component id="y" factory="Constant" x="100" y="130"/>
        <component id="buttons" factory="Constant" x="100" y="160"/>
        <component id="valid" factory="Constant" x="100" y="190"/>""";
    private static final String ROOT = PARTS + """
        <component id="a" factory="pad" x="300" y="100"/>
        <component id="b" factory="pad" x="300" y="300"/>
        <component id="plain" factory="Constant" x="400" y="200"/>
        <component id="legacy" factory="Pin" x="500" y="200"/>""";
    private static final String A = "<instance id='a' factory='pad' x='300' y='100'/>";
    private static final String B = "<instance id='b' factory='pad' x='300' y='300'/>";
    private static final String ZERO = "0".repeat(32);
    private static final String FULL = "1".repeat(32);
    private static final String EMPTY = ZERO + "|00000000|00000|0";
    private static final String TRACE = "<trace signals='x:0,y:0,buttons:0,valid:0'/>";
    private static final String INVALID = "INPUT_NOT_OPERABLE";

    private static String project(String version) {
        return """
            <project source="%s" version="1.0">
              <lib desc="#Wiring" name="0"/><main name="main"/>
              <circuit name="main">%s
                <comp name="pad" loc="(300,100)"/><comp name="pad" loc="(300,300)"/>
                <comp name="Constant" lib="0" loc="(400,200)"><a name="value" val="0x0"/></comp>
                <comp name="Pin" lib="0" loc="(500,200)"><a name="tristate" val="false"/></comp>
              </circuit>
              <circuit name="pad">%s
                <comp name="Pin" lib="0" loc="(200,100)">
                  <a name="output" val="true"/><a name="width" val="32"/><a name="facing" val="west"/>
                </comp>
                <wire from="(100,100)" to="(200,100)"/>
              </circuit>
            </project>""".formatted(version, TERMINALS, TERMINALS);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }

    private static Element parse(String text) throws Exception {
        return DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(new ByteArrayInputStream(text.getBytes(UTF_8))).getDocumentElement();
    }

    private static String encode(String text) {
        return Base64.getEncoder().encodeToString(text.getBytes(UTF_8));
    }

    private static String pointer(String path, String x) {
        return "<mouse rootCircuit='main' componentId='x' x='" + x +
            "' y='01010101' buttons='10001' valid='1'>" + path + "</mouse>";
    }

    private final BufferedWriter input;
    private final BufferedReader output;

    private MouseSourceTest(Process process, String project) throws Exception {
        input = process.outputWriter(UTF_8);
        output = process.inputReader(UTF_8);
        String init = "<session circuit='main' name='test.circ' frequency='2'>" + SOURCES + ROOT + "</session>";
        send(encode(init) + "\t" + encode(project));
        check(parse(output.readLine()).getTagName().equals("frame"), "initial frame");
    }

    private void send(String command) throws Exception {
        input.write(command.replace('\n', ' '));
        input.newLine();
        input.flush();
    }

    // With the clock stopped each accepted command publishes a frame.
    // Encoding and acknowledgement race, so consume them in either order.
    private Element command(String xml) throws Exception {
        send(xml);
        Element first = parse(output.readLine());
        boolean ack = first.getTagName().equals("ack");
        if (ack) check(!first.hasAttribute("error"), xml + ": " + first.getAttribute("error"));
        Element second = parse(output.readLine());
        Element frame = ack ? second : first;
        Element result = ack ? first : second;
        check(result.getTagName().equals("ack") && !result.hasAttribute("error")
            && frame.getTagName().equals("frame")
            && result.getAttribute("commandSequence").equals(frame.getAttribute("commandSequence")), xml);
        return frame;
    }

    private void reject(String xml, String code) throws Exception {
        send(xml);
        Element ack = parse(output.readLine());
        check(ack.getTagName().equals("ack") && ack.getAttribute("code").equals(code), xml);
    }

    private Element reading(String xml, String expected) throws Exception {
        Element frame = command(xml);
        NodeList samples = frame.getElementsByTagName("sample");
        check(samples.getLength() == 1, "one settled sample");
        String actual = samples.item(0).getTextContent();
        check(actual.equals(expected), "expected " + expected + ", received " + actual);
        return frame;
    }

    private static Element child(Element parent, String tag, String id) {
        NodeList items = parent.getElementsByTagName(tag);
        for (int i = 0; i < items.getLength(); i++) {
            Element item = (Element) items.item(i);
            if (item.getParentNode() == parent && item.getAttribute("id").equals(id)) return item;
        }
        throw new AssertionError("missing " + tag + " " + id);
    }

    private void interactive() throws Exception {
        reading(TRACE, EMPTY);
        reject(pointer("", FULL).replace("componentId='x'", "componentId='plain'"), INVALID);
        reject(pointer("", FULL).replace("componentId='x'", "componentId='legacy'"), INVALID);
        reject("<input componentId='x' bits='" + FULL + "'/>", INVALID);
        command("<peripheral generation='0'><pin componentId='y'/><pin componentId='valid'/></peripheral>");
        reject("<pin-pulse generation='1' componentId='valid'/>", INVALID);
        reject("<drive generation='1'><pin componentId='valid' bits='x'/></drive>", "INPUT_FORMAT");
        Element driven = reading("<drive generation='1'><pin componentId='y' bits='11000011'/>"
            + "<pin componentId='valid' bits='!'/></drive>", ZERO + "|11000011|00000|1");
        Element pin = child(child(driven, "peripheral", ""), "pin", "y");
        check(pin.getAttribute("input").equals("true") && pin.getAttribute("bits").equals("11000011"), "panel sample");
        command("<input componentId='legacy' bits='1'/>");
        command("<view>" + A + PARTS + "</view>");
        reading(TRACE, EMPTY);
        reject(pointer("", FULL), INVALID);
        reject(pointer("<instance id='b'/>", FULL), INVALID);
        reject(pointer("<instance id='a'/>", FULL).replace("rootCircuit='main'", "rootCircuit='pad'"), INVALID);
        reject(pointer("<instance id='a'/>", FULL).replace("componentId='x'", "componentId='buttons'"), INVALID);
        reject(pointer("<instance id='a'/>", FULL).replace("valid='1'", "valid='x'"), "INPUT_FORMAT");
        reject(pointer("<instance id='a'/>", FULL).replace("10001", "1000"), "INPUT_FORMAT");
        reading(TRACE, EMPTY);
        Element pressed = reading(pointer("<instance id='a'/>", FULL), FULL + "|01010101|10001|1");
        Element x = child(pressed, "component", "x");
        check(x.getTextContent().equals(FULL) && !x.hasAttribute("control") && !x.hasAttribute("input"), "live port");
        command("<mirror>" + B + PARTS + "</mirror>");
        reading(TRACE, FULL + "|01010101|10001|1");
        command("<view>" + B + PARTS + "</view>");
        reading(TRACE, EMPTY);
        reject(pointer("<instance id='a'/>", ZERO), INVALID);
        reading(pointer("<instance id='b'/>", ZERO), ZERO + "|01010101|10001|1");
        command("<view>" + A + PARTS + "</view>");
        reading(TRACE, FULL + "|01010101|00000|0");
        command("<view>" + ROOT + "</view>");
        reading(TRACE, ZERO + "|11000011|00000|1");
        reading("<trace signals='a:0,b:0'/>", FULL + "|" + ZERO);
        command("<view rootCircuit='pad'>" + PARTS + "</view>");
        reading(TRACE, EMPTY);
        reject(pointer("", FULL), INVALID);
        String sample = pointer("", FULL).replace("rootCircuit='main'", "rootCircuit='pad'");
        command("<toggle-propagation/>");
        reject(sample, "PERIPHERAL_NOT_READY");
        command("<toggle-propagation/>");
        reading(sample, FULL + "|01010101|10001|1");
        reading(sample.replace("buttons='10001' valid='1'", "buttons='00000' valid='0'"), FULL + "|01010101|00000|0");
        reading("<reset/>", EMPTY);
    }

    private static void experiment(String project) throws Exception {
        LoadedProject owner = new LoadedProject("device", "1", parse("""
            <load name="test.circ"><circuit name="main" components="x y buttons valid a b plain legacy"/>
              <circuit name="pad" components="x y buttons valid q" wires="100,100,200,100"/></load>"""),
            project.getBytes(UTF_8));
        Element start = parse("<experiment op='start' circuit='main'>" + SOURCES + """
            <drive component="x"/><drive component="x"><instance id="b"/></drive>
            <probe component="x" port="0"/><probe component="a" port="0"/><probe component="b" port="0"/>
            <set index="0" value="4294967295"/></experiment>""");
        CircuitExperiment run = new CircuitExperiment(owner, start);
        for (String op : new String[]{"start", "set", "reset"}) {
            String value = op.equals("set") ? "<set index='1' value='4294967295'/>" : "";
            Element request = parse("<experiment op='" + op + "'>" + value + "</experiment>");
            String actual = new String(run.execute(owner, request), UTF_8);
            String expected = "0 false " + (op.equals("reset") ? ZERO : FULL)
                + " " + ZERO + " " + (op.equals("set") ? FULL : ZERO) + " false";
            check(actual.equals(expected), op + " " + actual);
        }
        run.release();
    }

    private static void invalidTerminals(String project) throws Exception {
        Element init = parse("<session>" + SOURCES + "</session>");
        for (String changed : new String[]{
                project.replace("(100,190)", "(120,190)"),
                project.replace("val=\"0x0\"", "val=\"0x1\""),
                project.replace("val=\"5\"", "val=\"4\""),
                project.replace(TERMINALS, TERMINALS + TERMINALS)}) {
            LogisimFile file = NativeCircuitLoader.openChecked(changed.getBytes(UTF_8), "test.circ", null, new ArrayList<>());
            try {
                MouseSource.install(file, init, null);
                throw new AssertionError("accepted an invalid mouse group");
            } catch (SessionError error) {
                check(error.code.equals(INVALID), error.toString());
            }
        }
    }

    public static void main(String[] args) throws Exception {
        String project = project(args[0]);
        Process process = new ProcessBuilder(Path.of(System.getProperty("java.home"), "bin", "java").toString(),
            "-Djava.awt.headless=true", "-Duser.home=" + System.getProperty("user.home"),
            "-cp", System.getProperty("java.class.path"), CircuitSession.class.getName())
            .redirectError(ProcessBuilder.Redirect.DISCARD).start();
        try {
            new MouseSourceTest(process, project).interactive();
        } finally {
            process.destroyForcibly().waitFor();
        }
        experiment(project);
        invalidTerminals(project);
        System.out.println("Mouse source checks passed on " + args[0]);
    }
}
