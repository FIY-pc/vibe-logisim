package com.cburch.logisim.file;

import com.cburch.logisim.circuit.CircuitState;
import java.io.ByteArrayInputStream;
import java.lang.reflect.Field;
import java.nio.charset.StandardCharsets;
import java.util.Collection;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.Element;

/** A clock invalidates all subscribed states. An idle state must never build a backlog. */
public final class ExperimentStateCheck {
    private static Element xml(String text) throws Exception {
        return DocumentBuilderFactory.newInstance().newDocumentBuilder()
            .parse(new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8))).getDocumentElement();
    }

    public static void main(String[] args) throws Exception {
        String file = """
            <project source="%s" version="1.0">
              <lib name="0" desc="#Wiring"/><main name="main"/>
              <circuit name="main"><comp lib="0" name="Clock" loc="(100,100)"/></circuit>
            </project>""".formatted(args[0]);
        LoadedProject owner = new LoadedProject("clock", "1", xml("""
            <load name="clock.circ"><circuit name="main" components="clk"/></load>"""),
            file.getBytes(StandardCharsets.UTF_8));
        CircuitState idle = owner.project().getCircuitState();
        Field dirty = CircuitState.class.getDeclaredField("dirtyComponents");
        dirty.setAccessible(true);
        int initial = ((Collection<?>)dirty.get(idle)).size();
        CircuitExperiment run = new CircuitExperiment(owner, xml("""
            <experiment circuit="main"><probe component="clk" port="0"/></experiment>"""));
        for (int i = 0; i < 3; ++i) {
            if (i > 0) run.execute(owner, xml("<experiment op='reset'/>"));
            byte[] sample = run.execute(owner, xml("<experiment op='tick' count='257'/>"));
            String result = new String(sample, StandardCharsets.US_ASCII);
            if (!result.equals("257 false 1 true")) throw new AssertionError(result);
            int pending = ((Collection<?>)dirty.get(idle)).size();
            if (pending > initial)
                throw new AssertionError("Idle queue grew from " + initial + " to " + pending);
        }
        run.release();
    }
}
