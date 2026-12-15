package com.cburch.logisim.circuit;

import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.file.SessionError;
import com.cburch.logisim.instance.Instance;
import com.cburch.logisim.instance.StdAttr;
import com.cburch.logisim.instance.InstanceDataSingleton;
import com.cburch.logisim.std.io.Button;
import com.cburch.logisim.std.io.DotMatrix;
import com.cburch.logisim.std.io.HexDigit;
import com.cburch.logisim.std.io.Led;
import com.cburch.logisim.std.memory.Counter;
import com.cburch.logisim.std.wiring.Probe;
import com.cburch.logisim.std.wiring.Pin;
import java.util.*;
import org.w3c.dom.*;

/** One optional peripheral panel on the root state. Called only under the session lock. */
public final class Peripheral {
    private final String display, commit;
    private final Map<String, EndData> ports = new LinkedHashMap<>();
    private final Map<String, Component> pins = new LinkedHashMap<>();
    private final Map<String, Value> image = new LinkedHashMap<>();
    private long captured;
    private boolean committed;

    private static SessionError invalid() {
        return new SessionError("PERIPHERAL_INTERFACE", "Invalid or ambiguous peripheral interface");
    }

    private static boolean input(Component pin) {
        return pin.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(pin));
    }

    // Only the native factories have this port contract. A same-named
    // subcircuit (or library tool) does not acquire input capabilities.
    private static boolean instrument(Component c) {
        Object factory = c.getFactory();
        return factory instanceof Pin || factory instanceof Button || factory instanceof Probe
                || coordinateInputs(c) || factory instanceof Led || factory instanceof HexDigit || factory instanceof Counter;
    }

    // A two-row display is a passive pair of input buses. The native
    // factory, not a name or a user-supplied label, determines the ends.
    public static boolean coordinateInputs(Component c) {
        return c.getFactory() instanceof DotMatrix && c.getEnds().size() == 2
                && c.getEnd(0).isInput() && c.getEnd(1).isInput();
    }

    public static void coordinates(Element item, Component c, CircuitState state) {
        if (!coordinateInputs(c)) return;
        for (int i = 0; i < 2; i++) {
            EndData end = c.getEnd(i);
            // An unwired port stays at its origin. A floating wire has an
            // unknown coordinate and must never be mistaken for a zero.
            item.setAttribute(i == 0 ? "axisX" : "axisY",
                    state.getCircuit().isConnected(end.getLocation(), c)
                    ? bits(state.getValue(end.getLocation())) : "");
        }
    }

    private static Value sample(Component c, CircuitState state) {
        if (input(c)) return Pin.FACTORY.getValue(state.getInstanceState(c));
        if (c.getFactory() instanceof Button) {
            Object data = state.getInstanceState(c).getData();
            return data instanceof InstanceDataSingleton && Value.TRUE.equals(((InstanceDataSingleton) data).getValue())
                    ? Value.TRUE : Value.FALSE;
        }
        // Q for a counter, data (not decimal point) for a hex digit,
        // sensed wire for a probe, LED or output pin.
        return state.getValue(c.getEnd(0).getLocation());
    }

    private static Component unique(Map<String, Component> root, String id) {
        Component selected = root.get(id);
        if (selected == null) throw invalid();
        for (Component other : root.values())
            if (selected != other && other.getLocation().equals(selected.getLocation())
                    && other.getFactory().getName().equals(selected.getFactory().getName())) throw invalid();
        return selected;
    }

    public Peripheral(Element request, Map<String, Component> root) {
        display = request.getAttribute("display");
        commit = request.getAttribute("commit");
        if (!display.isEmpty()) {
            Component component = unique(root, display);
            if (!(component.getFactory() instanceof SubcircuitFactory)
                    || component.getEnds().size() > 64) throw invalid();
            boolean output = false;
            for (int index = 0; index < component.getEnds().size(); index++) {
                Component pin = ExactRuntimeObserver.pinOfEnd(component, index);
                if (pin == null) throw invalid();
                String label = pin.getAttributeSet().getValue(StdAttr.LABEL);
                EndData end = component.getEnd(index);
                if (label == null || label.isBlank() || label.length() > 128 || ports.put(label, end) != null
                        || end.isInput() != input(pin) || end.isInput() == end.isOutput()
                        || !pin.getAttributeSet().getValue(StdAttr.WIDTH).equals(end.getWidth())) throw invalid();
                output |= end.isOutput();
            }
            if (!output) throw invalid();
        }
        if (!commit.isEmpty() && (!ports.containsKey(commit) || !ports.get(commit).isOutput())) throw invalid();
        NodeList items = request.getElementsByTagName("pin");
        if (items.getLength() > 32) throw invalid();
        for (int i = 0; i < items.getLength(); i++) {
            String id = ((Element) items.item(i)).getAttribute("componentId");
            Component c = unique(root, id);
            if (!instrument(c) || pins.put(id, c) != null) throw invalid();
        }
    }

    /** Validate all pins and compute toggles against the current drive before mutating any bit. */
    public void drive(Element request, CircuitState state) {
        Map<Component, Value> next = new LinkedHashMap<>();
        NodeList items = request.getElementsByTagName("pin");
        if (items.getLength() == 0 || items.getLength() > pins.size()) throw invalid();
        for (int i = 0; i < items.getLength(); i++) {
            Element item = (Element) items.item(i);
            Component pin = pins.get(item.getAttribute("componentId"));
            if (pin == null || !input(pin) || next.containsKey(pin))
                throw new SessionError("INPUT_NOT_OPERABLE", "Unbound root input");
            String bits = item.getAttribute("bits");
            if (bits.length() != pin.getAttributeSet().getValue(StdAttr.WIDTH).getWidth())
                throw new SessionError("INPUT_FORMAT", "Wrong width");
            Value old = Pin.FACTORY.getValue(state.getInstanceState(pin));
            Value[] values = new Value[bits.length()];
            for (int j = 0; j < values.length; j++) {
                char bit = bits.charAt(bits.length() - 1 - j);
                if (bit == '0') values[j] = Value.FALSE;
                else if (bit == '1') values[j] = Value.TRUE;
                else if (bit == 'x') values[j] = Value.UNKNOWN;
                else if (bit == '!') values[j] = old.get(j) == Value.TRUE ? Value.FALSE : Value.TRUE;
                else throw new SessionError("INPUT_FORMAT", "Invalid bit");
            }
            next.put(pin, Value.create(values));
        }
        for (Map.Entry<Component, Value> entry : next.entrySet()) {
            Pin.FACTORY.setValue(state.getInstanceState(entry.getKey()), entry.getValue());
            state.markComponentAsDirty(entry.getKey());
        }
    }

    // Keep both edges under the same session lock, even on disconnect.
    public void pulse(String id, CircuitState state, Runnable settle) {
        Component pin = pins.get(id);
        if (pin == null || (!input(pin) && !(pin.getFactory() instanceof Button))
                || !Value.FALSE.equals(sample(pin, state)))
            throw new SessionError("INPUT_NOT_OPERABLE", "Select a low one-bit panel input");
        try {
            setLevel(pin, state, Value.TRUE);
            state.markComponentAsDirty(pin);
            settle.run();
        } finally {
            setLevel(pin, state, Value.FALSE);
            state.markComponentAsDirty(pin);
            settle.run();
        }
    }

    private static void setLevel(Component c, CircuitState state, Value value) {
        if (c.getFactory() instanceof Button) state.getInstanceState(c).setData(new InstanceDataSingleton(value));
        else Pin.FACTORY.setValue(state.getInstanceState(c), value);
    }

    public void reset() { image.clear(); committed = false; }

    public void inherit(Peripheral previous) {
        if (previous != null && display.equals(previous.display) && commit.equals(previous.commit)) {
            image.putAll(previous.image);
            captured = previous.captured;
            committed = previous.committed;
        }
    }

    /** Check a single commit word at each stable propagation. Never reconstruct a frame from deltas. */
    public boolean capture(CircuitState state, long ticks) {
        if (commit.isEmpty()) return false;
        Value value = state.getValue(ports.get(commit).getLocation());
        if (!value.isFullyDefined()) { reset(); return false; }
        if (value.equals(image.get(commit))) return false;
        committed = !image.isEmpty();
        captured = ticks;
        for (Map.Entry<String, EndData> entry : ports.entrySet())
            if (entry.getValue().isOutput())
                image.put(entry.getKey(), state.getValue(entry.getValue().getLocation()));
        return committed;
    }

    public boolean hasCommit() { return !commit.isEmpty(); }

    private static String bits(Value value) {
        return value.getWidth() == 0 ? "-" : value.toDisplayString(2).replace(" ", "");
    }

    public Element sample(Document doc, CircuitState state, long ticks, boolean stable, long generation) {
        Element result = doc.createElement("peripheral");
        result.setAttribute("generation", Long.toString(generation));
        result.setAttribute("display", display);
        result.setAttribute("committed", Boolean.toString(committed));
        result.setAttribute("commit", commit);
        if (stable && (commit.isEmpty() || !image.isEmpty()))
            result.setAttribute("captured", Long.toString(commit.isEmpty() ? ticks : captured));
        for (Map.Entry<String, EndData> entry : ports.entrySet()) {
            EndData end = entry.getValue();
            Element port = doc.createElement("port");
            port.setAttribute("name", entry.getKey());
            port.setAttribute("input", Boolean.toString(end.isInput()));
            port.setAttribute("width", end.getWidth().toString());
            if (end.isOutput() && result.hasAttribute("captured"))
                port.setAttribute("bits", bits(commit.isEmpty() ? state.getValue(end.getLocation()) : image.get(entry.getKey())));
            result.appendChild(port);
        }
        // The switches reflect the current root, not the earlier display commit.
        for (Map.Entry<String, Component> entry : pins.entrySet()) {
            Component c = entry.getValue();
            Element pin = doc.createElement("pin");
            pin.setAttribute("id", entry.getKey());
            pin.setAttribute("input", Boolean.toString(input(c)));
            if (stable) pin.setAttribute("bits", bits(sample(c, state)));
            if (stable) coordinates(pin, c, state);
            result.appendChild(pin);
        }
        return result;
    }
}
