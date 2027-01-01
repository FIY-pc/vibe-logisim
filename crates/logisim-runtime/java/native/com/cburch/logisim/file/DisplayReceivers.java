package com.cburch.logisim.file;

import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.*;
import com.cburch.logisim.data.*;
import java.util.*;
import org.w3c.dom.*;

/** Bind the native ends on each parent instance, independently of what the
 * two cameras happen to show. All access is under the session lock. */
final class DisplayReceivers {
    private record PortMap(Component component, int trigger) {}
    private final Map<Circuit, List<PortMap>> layouts = new IdentityHashMap<>();
    private final Map<CircuitState, List<Receiver>> roots = new IdentityHashMap<>();
    private final Map<CircuitState, Map<Component, Receiver>> screens = new IdentityHashMap<>();
    private final List<VramReceiver> memories = new ArrayList<>();

    DisplayReceivers(LogisimFile file, Element init, DocumentIds ids) {
        Map<Circuit, Map<Component, Component>> replacements = new IdentityHashMap<>();
        NodeList nodes = init.getElementsByTagName("display");
        for (int i = 0; i < nodes.getLength(); ++i) {
            Element d = (Element)nodes.item(i);
            Circuit sheet = file.getCircuit(d.getAttribute("circuit"));
            if (sheet == null) continue;
            Component c;
            try {
                c = CircuitSessionView.find(sheet.getNonWires(), CircuitSessionView.location(d), d);
            } catch (SessionError unavailable) {
                // An ambiguous receiver on a different sheet must not prevent
                // this root from running. View binding still rejects ambiguity.
                continue;
            }
            if (!(c.getFactory() instanceof SubcircuitFactory carrier)) continue;
            String[] widths = d.getAttribute("widths").split(",");
            if (widths.length != c.getEnds().size()) continue;
            boolean valid = true;
            for (int k = 0; k < widths.length; k++) {
                EndData end = c.getEnd(k);
                valid &= end.isInput() && !end.isOutput()
                        && end.getWidth().getWidth() == Integer.parseInt(widths[k])
                        && end.getLocation().equals(c.getLocation().translate(0, k * 20));
            }
            if (!valid) continue;
            if (d.hasAttribute("vram")) {
                if (!file.contains(carrier.getSubcircuit())) continue;
                VramReceiver device = new VramReceiver(carrier, d);
                replacements.computeIfAbsent(sheet, unused -> new IdentityHashMap<>()).put(c, device.replace(c));
                memories.add(device);
            } else {
                layouts.computeIfAbsent(sheet, unused -> new ArrayList<>())
                    .add(new PortMap(c, Integer.parseInt(d.getAttribute("trigger"))));
            }
        }
        replacements.forEach((sheet, parts) -> {
            CircuitMutation mutation = new CircuitMutation(sheet);
            parts.forEach(mutation::replace);
            mutation.execute(null);
            if (ids != null) {
                DocumentIds.Sheet index = ids.sheet(sheet);
                parts.forEach((old, next) -> {
                    String id = index.id(old);
                    if (id != null) index.put(id, next);
                });
            }
        });
    }

    void reset() {
        for (VramReceiver device : memories) device.reset();
        roots.clear();
        screens.clear();
    }

    private List<Receiver> bind(CircuitState root) {
        List<Receiver> receivers = new ArrayList<>();
        Deque<CircuitState> states = new ArrayDeque<>();
        states.push(root);
        while (!states.isEmpty()) {
            CircuitState state = states.pop();
            states.addAll(state.getSubstates());
            for (PortMap layout : layouts.getOrDefault(state.getCircuit(), Collections.emptyList())) {
                Receiver receiver = new Receiver(state, layout);
                screens.computeIfAbsent(state, unused -> new IdentityHashMap<>()).put(layout.component, receiver);
                if (layout.trigger >= 0) receivers.add(receiver);
            }
        }
        return receivers;
    }

    void capture(Set<CircuitState> active) {
        if (layouts.isEmpty()) return;
        for (CircuitState root : active)
            for (Receiver receiver : roots.computeIfAbsent(root, this::bind)) receiver.capture();
    }

    boolean supports(CircuitState state, Component c) {
        return screens.containsKey(state) && screens.get(state).containsKey(c);
    }

    String sample(CircuitState state, Component c) {
        Map<Component, Receiver> local = screens.get(state);
        Receiver receiver = local == null ? null : local.get(c);
        return receiver == null ? null : receiver.sample();
    }

    String vram(CircuitState state, Component c) {
        return c.getFactory() instanceof VramReceiver receiver ? receiver.sample(state, c) : null;
    }

    private static final class Receiver {
        final CircuitState state;
        final PortMap layout;
        final boolean[] wired;
        final Value[] image;
        Value last;

        Receiver(CircuitState state, PortMap layout) {
            this.state = state;
            this.layout = layout;
            Component c = layout.component;
            wired = new boolean[c.getEnds().size()];
            image = layout.trigger < 0 ? null : new Value[wired.length];
            for (int k = 0; k < wired.length; k++)
                wired[k] = state.getCircuit().isConnected(c.getEnd(k).getLocation(), c);
        }

        Value read(int k) {
            if (!wired[k]) return null;
            EndData end = layout.component.getEnd(k);
            Value v = state.getValue(end.getLocation());
            return v.getWidth() == end.getWidth().getWidth() ? v : null;
        }

        void capture() {
            Value trigger = read(layout.trigger);
            if (trigger == null || !trigger.isFullyDefined()) {
                last = null;
                return;
            }
            if (trigger.equals(last)) return;
            last = trigger;
            for (int k = 0; k < wired.length; k++) image[k] = read(k);
        }

        // Live ports have no history. Only format values for a stable frame
        // being sent to a camera, never for every tick of a hidden screen.
        String sample() {
            if (image != null && last == null) return null;
            StringJoiner words = new StringJoiner("|");
            for (int k = 0; k < wired.length; k++) {
                Value value = image == null ? read(k) : image[k];
                words.add(value == null ? "" : value.toDisplayString(2).replace(" ", ""));
            }
            return words.toString();
        }
    }
}
