package com.cburch.logisim.circuit;

import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.BitWidth;
import com.cburch.logisim.data.Direction;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.file.LogisimFile;
import com.cburch.logisim.file.SessionError;
import com.cburch.logisim.instance.InstanceDataSingleton;
import com.cburch.logisim.instance.InstanceState;
import com.cburch.logisim.instance.StdAttr;
import com.cburch.logisim.std.wiring.Constant;
import java.util.*;
import java.util.regex.Pattern;
import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

/** One four-terminal device in the private simulation copy. Keep the
 * stock Constant's geometry and name for native selectors and wiring.
 * Only the circuit state of a particular occurrence holds its sample. */
public final class MouseSource extends Constant {
    private static final String[] FIELDS = {"x", "y", "buttons", "valid"};
    private static final Pattern BITS = Pattern.compile("[01]+");
    private final Component[] outputs = new Component[4];

    private MouseSource() {}

    /** The document reader supplies only complete, validated groups. Bind
     * the actual loaded terminals again, on local definitions exclusively.
     * The editor's shared LoadedProject must never be passed here. */
    public static void install(LogisimFile file, Element init, DocumentIds ids) {
        NodeList items = init.getElementsByTagName("mouse-source");
        if (items.getLength() == 0) return;
        Map<String, List<Element>> sheets = new HashMap<>();
        for (int i = 0; i < items.getLength(); i++) {
            Element item = (Element) items.item(i);
            if (item.getParentNode() == init)
                sheets.computeIfAbsent(item.getAttribute("circuit"), k -> new ArrayList<>()).add(item);
        }
        for (Circuit sheet : file.getCircuits()) {
            List<Element> sources = sheets.get(sheet.getName());
            if (sources == null) continue;
            Map<Location, Component> terminals = new HashMap<>();
            for (Component c : sheet.getNonWires()) {
                if (!c.getFactory().getName().equals("Constant")) continue;
                Location at = c.getLocation();
                terminals.put(at, terminals.containsKey(at) ? null : c);
            }
            CircuitMutation mutation = new CircuitMutation(sheet);
            Map<Component, Component> replaced = new IdentityHashMap<>();
            for (Element source : sources) {
                int x = Integer.parseInt(source.getAttribute("x"));
                int y = Integer.parseInt(source.getAttribute("y"));
                int[] widths = {Integer.parseInt(source.getAttribute("widthX")),
                    Integer.parseInt(source.getAttribute("widthY")), 5, 1};
                Component[] old = new Component[4];
                for (int i = 0; i < old.length; i++) {
                    Component c = terminals.get(Location.create(x, Math.addExact(y, i * 30)));
                    if (c == null || replaced.containsKey(c) || c.getFactory().getClass() != Constant.class
                            || c.getAttributeSet().getValue(StdAttr.FACING) != Direction.EAST
                            || c.getAttributeSet().getValue(Constant.ATTR_VALUE) != 0
                            || c.getEnd(0).getWidth().getWidth() != widths[i])
                        throw new SessionError("INPUT_NOT_OPERABLE", "Mouse terminals changed");
                    old[i] = c;
                }
                MouseSource group = new MouseSource();
                for (int i = 0; i < old.length; i++) {
                    Component c = old[i];
                    Component next = group.createComponent(c.getLocation(), (AttributeSet) c.getAttributeSet().clone());
                    group.outputs[i] = next;
                    mutation.replace(c, next);
                    replaced.put(c, next);
                }
            }
            mutation.execute(null);
            // Experiments have already paired ids with the original load
            // order. Interactive sessions bind their selectors afterwards.
            if (ids != null) {
                DocumentIds.Sheet index = ids.sheet(sheet);
                replaced.forEach((old, next) -> index.put(index.id(old), next));
            }
        }
    }

    static Value sample(Component c, CircuitState state) {
        if (state.getInstanceState(c).getData() instanceof InstanceDataSingleton data)
            return (Value) data.getValue();
        return Value.createKnown(c.getEnd(0).getWidth(), 0);
    }

    @Override public void propagate(InstanceState state) {
        if (state.getData() instanceof InstanceDataSingleton data)
            state.setPort(0, (Value) data.getValue(), 1);
        else super.propagate(state);
    }

    private static void set(CircuitState state, Component c, Value value) {
        state.getInstanceState(c).setData(new InstanceDataSingleton(value));
        state.markComponentAsDirty(c);
    }

    /** Parse every word before mutating any state. The caller settles once. */
    public static MouseSource drive(CircuitState state, Component anchor, Element request) {
        if (anchor == null || !(anchor.getFactory() instanceof MouseSource group) || anchor != group.outputs[0])
            throw new SessionError("INPUT_NOT_OPERABLE", "Select the X terminal of a mouse");
        Value[] values = new Value[4];
        for (int i = 0; i < values.length; i++) {
            BitWidth width = group.outputs[i].getEnd(0).getWidth();
            String bits = request.getAttribute(FIELDS[i]);
            if (bits.length() != width.getWidth() || !BITS.matcher(bits).matches())
                throw new SessionError("INPUT_FORMAT", "Invalid mouse word");
            values[i] = Value.createKnown(width, Integer.parseUnsignedInt(bits, 2));
        }
        for (int i = 0; i < values.length; i++) set(state, group.outputs[i], values[i]);
        return group;
    }

    /** Leaving a view invalidates the pointer but keeps its last coordinates. */
    public void release(CircuitState state) {
        set(state, outputs[2], Value.createKnown(outputs[2].getEnd(0).getWidth(), 0));
        set(state, outputs[3], Value.FALSE);
    }
}
