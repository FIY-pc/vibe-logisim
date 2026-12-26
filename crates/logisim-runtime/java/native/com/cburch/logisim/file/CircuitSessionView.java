package com.cburch.logisim.file;

import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.Location;
import java.util.*;
import org.w3c.dom.*;

/** A view resolves existing substates of one root; it never creates or clones state. */
final class CircuitSessionView {
    Circuit root;
    Circuit circuit;
    Map<String, Component> components;
    /** Counts the instances shown; a frame of a new one carries everything. */
    long generation;
    /** The ids of the shown instance's path, as the host named them. */
    List<String> ids = new ArrayList<>();
    private List<Component> path = new ArrayList<>();

    private CircuitSessionView(Circuit root) {
        this.root = root; circuit = root;
    }

    CircuitSessionView(Circuit root, Element init) {
        this(root);
        components = bind(circuit, init);
    }

    /** Bind a separate view only if the requested instance already exists. */
    CircuitSessionView mirror(Element request, CircuitState rootState) {
        CircuitSessionView next = new CircuitSessionView(root);
        next.navigate(request, rootState, () -> {});
        return next;
    }

    /** Navigation replaces the lists and map. Keep this exact binding,
     * resolving its state afresh after a reset. */
    CircuitSessionView snapshot() {
        CircuitSessionView saved = new CircuitSessionView(root);
        saved.path = path;
        saved.ids = ids;
        saved.circuit = circuit;
        saved.components = components;
        return saved;
    }

    static Location location(Element item) {
        return Location.create(Integer.parseInt(item.getAttribute("x")), Integer.parseInt(item.getAttribute("y")));
    }

    static Component find(Collection<Component> candidates, Location loc, Element item) {
        Component found = null;
        int matches = 0;
        for (Component c : candidates) {
            if (!c.getLocation().equals(loc) || !c.getFactory().getName().equals(item.getAttribute("factory"))) continue;
            matches++;
            found = c;
        }
        // (x, y, factory) is the whole selector; stacked exact copies are unaddressable by design.
        if (matches > 1) throw new SessionError("COMPONENT_AMBIGUOUS", "元件定位有歧义: " + loc + " 处堆叠了 "
                + matches + " 个 " + item.getAttribute("factory") + "；请删除或移开重复元件后重试");
        if (found == null) throw new SessionError("COMPONENT_MISSING", "找不到元件: " + item.getAttribute("factory") + " " + loc);
        return found;
    }

    private static Map<String, Component> bind(Circuit circuit, Element request) {
        Map<String, Component> result = new LinkedHashMap<>();
        // Bind an entire view in one pass over the circuit. A location alone
        // need not be unique, so keep every candidate for the selector check.
        Map<Location, List<Component>> at = new HashMap<>();
        for (Component c : circuit.getNonWires())
            at.computeIfAbsent(c.getLocation(), ignored -> new ArrayList<>()).add(c);
        NodeList nodes = request.getElementsByTagName("component");
        for (int i = 0; i < nodes.getLength(); i++) {
            Element node = (Element) nodes.item(i);
            // A restored session can contain a separate child view. Its ids
            // can be identical to the root's, but never name the same parts.
            if (node.getParentNode() != request) continue;
            Location loc = location(node);
            Component component = find(at.getOrDefault(loc, Collections.emptyList()), loc, node);
            if (result.put(node.getAttribute("id"), component) != null)
                throw new SessionError("DUPLICATE_ID", "Duplicate component ID");
        }
        return result;
    }

    static CircuitState resolve(CircuitState state, List<Component> path) {
        for (Component c : path) {
            Object data = state.getData(c);
            if (!(data instanceof CircuitState) || ((CircuitState)data).getParentState() != state)
                throw new SessionError("INSTANCE_NOT_READY", "Subcircuit state is not available; propagate the parent first");
            state = (CircuitState)data;
        }
        return state;
    }

    CircuitState resolve(CircuitState state) { return resolve(state, path); }
    boolean nested() { return !path.isEmpty(); }

    /** Switches to the requested instance; {@code beforeSwitch} runs only after the target is valid. */
    void navigate(Element request, CircuitState rootState, Runnable beforeSwitch) {
        Circuit target = rootState.getCircuit();
        List<Component> next = new ArrayList<>();
        List<String> nextIds = new ArrayList<>();
        NodeList nodes = request.getElementsByTagName("instance");
        if (nodes.getLength() > 64) throw new SessionError("PATH_TOO_DEEP", "Instance path is too deep");
        for (int i = 0; i < nodes.getLength(); i++) {
            Element node = (Element)nodes.item(i);
            Component c = find(target.getNonWires(), location(node), node);
            if (!(c.getFactory() instanceof SubcircuitFactory)) throw new SessionError("NOT_SUBCIRCUIT", "Not a subcircuit");
            next.add(c); nextIds.add(node.getAttribute("id")); target = ((SubcircuitFactory)c.getFactory()).getSubcircuit();
        }
        Map<String, Component> mapped = bind(target, request);
        resolve(rootState, next);
        beforeSwitch.run();
        root = rootState.getCircuit();
        path = next; ids = nextIds; circuit = target; components = mapped; generation++;
    }

    void checkInput(Component component) {
        if (nested() && component.getFactory() instanceof com.cburch.logisim.std.wiring.Pin)
            throw new SessionError("PARENT_INPUT", "此输入由父电路驱动，请返回父图修改信号");
    }
}
