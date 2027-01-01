package com.cburch.logisim.file;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.SubcircuitFactory;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.instance.InstanceState;
import java.util.Collections;
import java.util.Map;
import java.util.WeakHashMap;
import org.w3c.dom.Element;
import vibe.peripherals.Vram;

/** Only in a private simulation. Keep the passive subcircuit's own ports,
 * artwork and child state. A parallel tap would change junction counts. */
final class VramReceiver extends SubcircuitFactory {
    private final Vram memory;
    // Logisim owns the instance data slot for the substate itself. Use that
    // exact substate as the key without retaining a discarded preview root.
    private final Map<CircuitState, Vram.Memory> states = Collections.synchronizedMap(new WeakHashMap<>());

    VramReceiver(SubcircuitFactory carrier, Element definition) {
        super(carrier.getSubcircuit());
        memory = new Vram(definition.getAttribute("vram"),
            Integer.parseInt(definition.getAttribute("cols")), Integer.parseInt(definition.getAttribute("rows")),
            Integer.parseInt(definition.getAttribute("bits")));
    }

    Component replace(Component display) {
        if (display.getEnds().size() != 5) throw new IllegalArgumentException("Invalid screen ports");
        for (int i = 0; i < 5; i++) {
            if (display.getEnd(i).getWidth().getWidth() != memory.width(i))
                throw new IllegalArgumentException("Invalid screen port width");
        }
        return createComponent(display.getLocation(), (AttributeSet) display.getAttributeSet().clone());
    }

    @Override public void propagate(InstanceState state) {
        super.propagate(state);
        CircuitState child = (CircuitState) state.getData();
        memory.propagate(state, states.computeIfAbsent(child, unused -> new Vram.Memory()));
    }

    void reset() { states.clear(); }

    String sample(CircuitState state, Component display) {
        return memory.frame(states.get(state.getData(display))).hex();
    }
}
