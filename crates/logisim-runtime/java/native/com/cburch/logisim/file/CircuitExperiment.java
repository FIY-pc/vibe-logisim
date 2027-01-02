package com.cburch.logisim.file;

import com.cburch.logisim.circuit.*;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.*;
import com.cburch.logisim.std.memory.StudioMemory;
import com.cburch.logisim.std.io.StudioMatrix;
import com.cburch.logisim.std.wiring.Clock;
import com.cburch.logisim.std.wiring.Pin;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.w3c.dom.*;

/** Headless stable-tick commands on a dedicated worker, never the editor's state. */
final class CircuitExperiment {
    private final LoadedProject owner;
    private final String revision;
    private final Circuit circuit;
    private final DisplayReceivers displays;
    private final List<Probe> inputs = new ArrayList<>();
    private final List<Probe> probes = new ArrayList<>();
    private CircuitState root;
    private long ticks;
    private boolean failed;
    private final boolean clocked;

    private record Probe(List<Component> path, Component component, int end) {
        Value read(CircuitState root) {
            return CircuitSessionView.resolve(root, path).getValue(component.getEnd(end).getLocation());
        }
    }

    private static boolean hasClock(Circuit circuit, Set<Circuit> seen) {
        if (!seen.add(circuit)) return false;
        for (Component c : circuit.getNonWires()) {
            if (c.getFactory() instanceof Clock) return true;
            if (c.getFactory() instanceof SubcircuitFactory sub && hasClock(sub.getSubcircuit(), seen))
                return true;
        }
        return false;
    }

    CircuitExperiment(LoadedProject loaded, Element init) {
        if (!loaded.messages.isEmpty()) throw new IllegalArgumentException("The project reported compatibility warnings while loading.");
        owner = loaded;
        revision = loaded.revision;
        circuit = loaded.file.getCircuit(init.getAttribute("circuit"));
        if (circuit == null) throw new IllegalArgumentException("Circuit not found: " + init.getAttribute("circuit"));
        MouseSource.install(loaded.file, init, loaded.ids);
        clocked = hasClock(circuit, new HashSet<>());
        displays = new DisplayReceivers(loaded.file, init, loaded.ids);
        NodeList drives = init.getElementsByTagName("drive");
        for (int i = 0; i < drives.getLength(); i++) {
            Element item = (Element) drives.item(i);
            Probe drive = locate(item, 0);
            Component c = drive.component();
            if (!(drive.path().isEmpty() && c.getFactory() instanceof Pin && Pin.FACTORY.isInputPin(Instance.getInstanceFor(c)))
                    && !(c.getFactory() instanceof MouseSource) && !c.getFactory().getName().equals("Button"))
                throw new IllegalArgumentException("Only root input pins, buttons and mouse outputs can be driven.");
            if (inputs.contains(drive)) throw new IllegalArgumentException("An input was specified more than once.");
            inputs.add(drive);
        }
        NodeList signals = init.getElementsByTagName("probe");
        for (int i = 0; i < signals.getLength(); i++) {
            Element item = (Element) signals.item(i);
            probes.add(locate(item, Integer.parseInt(item.getAttribute("port"))));
        }
        apply(init, true);
    }

    private Probe locate(Element item, int end) {
        List<Component> path = new ArrayList<>();
        Circuit local = circuit;
        NodeList chain = item.getElementsByTagName("instance");
        for (int j = 0; j < chain.getLength(); j++) {
            String id = ((Element) chain.item(j)).getAttribute("id");
            Component child = DocumentIds.component(owner.ids.sheet(local), id);
            if (!(child.getFactory() instanceof SubcircuitFactory sub))
                throw new IllegalArgumentException("Invalid instance path at " + id);
            path.add(child);
            local = sub.getSubcircuit();
        }
        Component c = DocumentIds.component(owner.ids.sheet(local), item.getAttribute("component"));
        if (end >= 0) c.getEnd(end);
        return new Probe(path, c, end);
    }

    private byte[] device(Element request) {
        Probe p = locate(request, -1);
        Component c = p.component();
        CircuitState local = CircuitSessionView.resolve(root, p.path());
        String result = switch (request.getAttribute("kind")) {
            case "memory" -> StudioMemory.readPage(c, local, request);
            case "matrix" -> StudioMatrix.rows(c, local);
            case "vram" -> {
                String image = displays.vram(local, c);
                yield image == null ? "unsupported" : "vram " + image;
            }
            case "display" -> {
                if (!displays.supports(local, c)) yield "unsupported";
                String sample = displays.sample(local, c);
                if (sample == null) yield "empty";
                StringBuilder words = new StringBuilder("display");
                for (String word : sample.split("\\|", -1)) words.append(' ').append(word.isEmpty() ? "-" : word);
                yield words.toString();
            }
            default -> "unsupported";
        };
        return (ticks + " " + result).getBytes(StandardCharsets.US_ASCII);
    }

    private void settle() {
        root.getPropagator().propagate();
        if (root.getPropagator().isOscillating() || StudioPropagation.pending(root))
            throw new IllegalStateException("Signal propagation did not settle. Reset or stop this experiment.");
        displays.capture(Collections.singleton(root));
        failed = false;
    }

    private void tick() {
        if (!clocked) throw new IllegalArgumentException("Cannot advance a tick because the circuit has no built-in clock.");
        failed = true;
        root.getPropagator().tick();
        settle();
        ticks++;
    }

    private static Value word(int width, String text) {
        long n = Long.parseLong(text);
        if (n < 0 || width < 1 || width > 32 || n >= (1L << width))
            throw new IllegalArgumentException("Value " + text + " exceeds the " + width + "-bit port range.");
        return Value.createKnown(com.cburch.logisim.data.BitWidth.create(width), (int)n);
    }

    private void apply(Element request, boolean reset) {
        Map<Probe,Value> changes = new LinkedHashMap<>();
        NodeList values = request.getElementsByTagName("set");
        for (int i = 0; i < values.getLength(); i++) {
            Element item = (Element) values.item(i);
            Probe drive = inputs.get(Integer.parseInt(item.getAttribute("index")));
            Component c = drive.component();
            if (reset && !(c.getFactory() instanceof Pin)
                    && !(drive.path().isEmpty() && c.getFactory() instanceof MouseSource))
                throw new IllegalArgumentException("Only input pins and mouse outputs on the root circuit accept initial values.");
            changes.put(drive, word(c.getEnd(0).getWidth().getWidth(), item.getAttribute("value")));
        }
        failed = true;
        if (reset) {
            // Project creates its own state on first load. Its simulator is stopped,
            // so leaving it subscribed would queue clock changes nobody propagates.
            CircuitWorkbench.releaseState(root == null ? owner.project().getCircuitState() : root);
            displays.reset();
            root = new CircuitState(owner.project(), circuit);
            ticks = 0;
        }
        changes.forEach((drive, v) -> {
            CircuitState local = CircuitSessionView.resolve(root, drive.path());
            Component c = drive.component();
            if (c.getFactory() instanceof Pin) Pin.FACTORY.setValue(local.getInstanceState(c), v);
            else local.getInstanceState(c).setData(new InstanceDataSingleton(v));
            local.markComponentAsDirty(c);
        });
        settle();
    }

    void release() {
        CircuitWorkbench.releaseState(root);
        displays.reset();
        root = null;
    }

    byte[] execute(LoadedProject loaded, Element request) {
        if (owner != loaded || !revision.equals(loaded.revision)) throw new IllegalStateException("Experiment lost");
        String op = request.getAttribute("op");
        if (failed && !op.equals("reset")) throw new IllegalStateException("Reset or stop this experiment.");
        boolean timeout = false;
        switch (op) {
            case "reset" -> apply(request, true);
            case "set" -> apply(request, false);
            case "tick" -> {
                long count = Long.parseLong(request.getAttribute("count"));
                for (long n = 0; n < count; n++) tick();
            }
            case "until" -> {
                long limit = Long.parseLong(request.getAttribute("limit"));
                Probe probe = probes.get(Integer.parseInt(request.getAttribute("index")));
                boolean change = !request.hasAttribute("value");
                Value initial = probe.read(root);
                Value target = change ? initial : word(initial.getWidth(), request.getAttribute("value"));
                while (probe.read(root).equals(target) == change) {
                    if (limit-- == 0) { timeout = true; break; }
                    tick();
                }
            }
            case "device" -> { return device(request); }
            case "read", "start" -> {}
            default -> throw new IllegalArgumentException("Unknown simulation operation: " + op);
        }
        StringBuilder result = new StringBuilder().append(ticks).append(' ').append(timeout);
        for (Probe p : probes) result.append(' ').append(p.read(root).toDisplayString(2).replace(" ", ""));
        result.append(' ').append(clocked);
        return result.toString().getBytes(StandardCharsets.US_ASCII);
    }
}
