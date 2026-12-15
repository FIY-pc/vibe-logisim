package com.cburch.logisim.circuit;

import com.cburch.hex.HexModel;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.Attribute;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.file.LogisimFile;
import com.cburch.logisim.file.Options;
import com.cburch.logisim.std.memory.Rom;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Read-only input to the isolated evaluator. Resolve bits on the loaded
 * circuit, after WireRepair, including splitters and tunnels. Numbers are
 * local to one sheet in one reply. No geometry or text is written back.
 */
public final class CircuitNetlist {
    private final Circuit circuit;
    private final DocumentIds ids;
    private final DocumentIds.Sheet sheet;
    private final Map<WireThread, Integer> threads = new IdentityHashMap<>();
    private final Map<Location, List<Integer>> points = new HashMap<>();
    private int nextBit;
    private boolean oneBitPorts = true;

    private CircuitNetlist(Circuit circuit, DocumentIds ids) {
        this.circuit = circuit;
        this.ids = ids;
        sheet = ids.sheet(circuit);
    }

    public static byte[] read(LogisimFile file, DocumentIds ids, String name, String digest) {
        return read(file, ids, name, digest, false, null);
    }

    public static byte[] inputs(LogisimFile file, DocumentIds ids, String name, String digest,
                                Map<String, Integer> groups) {
        return read(file, ids, name, digest, true, groups);
    }

    private static byte[] read(LogisimFile file, DocumentIds ids, String name, String digest,
                               boolean interactive, Map<String, Integer> groups) {
        // Propagator.updateRandomness perturbs the event schedule above 1.
        if (file.getOptions().getAttributeSet().getValue(Options.sim_rand_attr) > 1)
            throw new IllegalArgumentException("随机传播延迟需要原版仿真");
        Circuit circuit = file.getCircuit(name);
        if (circuit == null) throw new IllegalArgumentException("找不到电路");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("runtimeVersion", String.valueOf(com.cburch.logisim.Main.VERSION));
        result.put("runtimeJarSha256", digest);
        // The accompanying live session accepts a running clock at handover.
        if (interactive) {
            result.put("resumeClock", true);
            // Can sample reset defaults separately from restored inputs and
            // resume a waveform whose first sample was a reset.
            result.put("resumeReset", true);
        }
        Map<String, Object> circuits = new LinkedHashMap<>();
        RomReader roms = new RomReader();
        Queue<Circuit> pending = new ArrayDeque<>();
        boolean resumeTrace = interactive;
        pending.add(circuit);
        while (!pending.isEmpty()) {
            Circuit current = pending.remove();
            if (circuits.containsKey(current.getName())) continue;
            if (circuits.size() >= 1024 || file.getCircuit(current.getName()) != current)
                throw new IllegalArgumentException("子电路不在当前工程或数量过多");
            CircuitNetlist sheet = new CircuitNetlist(current, ids);
            // Group only the displayed sheet. A subcircuit instance connects
            // all its outer terminals for sampling, like any other component.
            Regions regions = groups == null || current != circuit ? null : new Regions();
            circuits.put(current.getName(), sheet.components(pending, roms, interactive, regions));
            resumeTrace &= sheet.oneBitPorts;
            if (regions != null) {
                regions.first.forEach((id, net) -> groups.put(id, regions.root(net)));
                result.put("inputGroups", sheet.inputGroups(groups));
            }
        }
        // This bridge can resume the exact single-bit waveform, including
        // the width the original trace reports for every selected port.
        if (resumeTrace) result.put("resumeTrace", true);
        result.put("circuits", circuits);
        StringBuilder out = new StringBuilder();
        ExactRuntimeObserver.Json.writeCompact(result, out);
        return out.toString().getBytes(StandardCharsets.UTF_8);
    }

    // A component can depend on any of its terminals. Connect their bit ids
    // for sampling only, without changing the circuit's actual wire threads.
    private static final class Regions {
        final Map<String, Integer> first = new HashMap<>();
        final Map<Integer, Integer> parent = new HashMap<>();

        int root(int net) {
            int at = net;
            while (parent.containsKey(at)) at = parent.get(at);
            while (net != at) net = parent.put(net, at);
            return at;
        }

        void add(String id, List<Integer> bits) {
            if (bits.size() != 1) throw new IllegalArgumentException("多位连接需要原版仿真");
            int net = bits.get(0);
            Integer other = first.putIfAbsent(id, net);
            if (other == null) return;
            int left = root(other), right = root(net);
            if (left != right) parent.put(right, left);
        }
    }

    // Report the loaded wire geometry, including splits made by WireRepair.
    private Map<String, Object> inputGroups(Map<String, Integer> groups) {
        List<Object> wires = new ArrayList<>(), loose = new ArrayList<>();
        Set<WireBundle> checked = Collections.newSetFromMap(new IdentityHashMap<>());
        for (Wire wire : circuit.getWires()) {
            Location a = wire.getEnd0(), b = wire.getEnd1();
            WireBundle bundle = circuit.wires.getWireBundle(a);
            // A wire drawn in empty space has no computed bit thread. A
            // floating probe can look the same. Check every point of the
            // repaired bundle before keeping just its original drawing.
            if (bundle != null && bundle.threads == null && bundle.isValid()
                    && bundle == circuit.wires.getWireBundle(b)) {
                if (checked.add(bundle)) {
                    for (Location point : bundle.points) {
                        for (Component part : circuit.getComponents(point))
                            if (!(part instanceof Wire)) throw new IllegalArgumentException("连线端口位宽尚未确定");
                    }
                }
                loose.add(List.of(a.getX(), a.getY(), b.getX(), b.getY()));
                continue;
            }
            int net = bits(a, 1).get(0);
            if (bits(b, 1).get(0) != net) throw new IllegalArgumentException("连线网络不明确");
            wires.add(List.of(a.getX(), a.getY(), b.getX(), b.getY(), net));
        }
        return Map.of("components", groups, "wires", wires, "loose", loose);
    }

    private List<Object> components(Queue<Circuit> pending, RomReader roms, boolean interactive, Regions regions) {
        circuit.wires.ensureComputed();
        Set<WidthIncompatibilityData> errors = circuit.getWidthIncompatibilityData();
        if (errors != null && !errors.isEmpty()) throw new IllegalArgumentException("电路有位宽冲突");
        List<Object> result = new ArrayList<>();
        for (Component part : circuit.getNonWires()) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", sheet.id(part));
            item.put("factory", part.getFactory().getClass().getName());
            item.put("name", part.getFactory().getName());
            if (interactive && part.getFactory() instanceof com.cburch.logisim.std.wiring.Pin) {
                var box = part.getBounds().expand(2);
                item.put("poke", List.of(box.getX(), box.getY(), box.getWidth(), box.getHeight()));
            }
            DocumentIds.Sheet child = null;
            if (part.getFactory() instanceof SubcircuitFactory) {
                Circuit target = ((SubcircuitFactory) part.getFactory()).getSubcircuit();
                pending.add(target);
                child = ids.sheet(target);
                item.put("child", target.getName());
            }
            Map<String, String> attrs = new LinkedHashMap<>();
            AttributeSet attributes = part.getAttributeSet();
            if (part.getFactory() instanceof Rom) item.put("rom", roms.read(part));
            for (Attribute<?> attr : attributes.getAttributes()) {
                if (attr != Rom.CONTENTS_ATTR) attrs.put(attr.getName(), standard(attributes, attr));
            }
            item.put("attrs", attrs);
            List<Object> ends = new ArrayList<>();
            for (int i = 0; i < part.getEnds().size(); i++) {
                EndData end = part.getEnd(i);
                Map<String, Object> port = new LinkedHashMap<>();
                NativePortSemantics.putDirection(port, part, i);
                if (child != null) {
                    String pin = child.id(ExactRuntimeObserver.pinOfEnd(part, i));
                    if (pin == null) throw new IllegalArgumentException("无法确认子电路引脚");
                    port.put("pin", pin);
                }
                Location at = end.getLocation();
                int width = end.getWidth().getWidth();
                // A probe can borrow its net width for evaluation while
                // still declaring zero width in CircuitTrace.
                if (width != 1) oneBitPorts = false;
                if (width == 0 && part.getFactory() instanceof com.cburch.logisim.std.wiring.Probe)
                    width = circuit.getWidth(at).getWidth();
                List<Integer> nets = bits(at, width);
                if (regions != null) regions.add(sheet.id(part), nets);
                port.put("bits", nets);
                ends.add(port);
            }
            item.put("ends", ends);
            result.add(item);
        }
        return result;
    }

    // Count definitions, not repeated instances. Read the loaded words once
    // without re-encoding or parsing Logisim's textual memory format.
    private static final class RomReader {
        private int remaining = 262144;

        List<Long> read(Component part) {
            HexModel memory = part.getAttributeSet().getValue(Rom.CONTENTS_ATTR);
            int address = part.getEnd(1).getWidth().getWidth();
            int data = part.getEnd(0).getWidth().getWidth();
            if (address < 2 || address > 16 || (1 << address) > remaining)
                throw new IllegalArgumentException("ROM 容量超出加速范围");
            int count = 1 << address;
            // An omitted contents attribute can leave an 8x8 model even
            // when the address or data terminal was resized in the XML.
            if (memory == null || memory.getFirstOffset() != 0 || memory.getLastOffset() != count - 1
                    || memory.getValueWidth() != data)
                throw new IllegalArgumentException("ROM 内容与端口位宽不匹配");
            remaining -= count;
            List<Long> words = new ArrayList<>(count);
            for (int i = 0; i < count; i++) words.add(Integer.toUnsignedLong(memory.get(i)));
            return words;
        }
    }

    private static <T> String standard(AttributeSet set, Attribute<T> attr) {
        return attr.toStandardString(set.getValue(attr));
    }

    private List<Integer> bits(Location at, int width) {
        WireBundle bundle = circuit.wires.getWireBundle(at);
        if (bundle == null) {
            // Co-located ends can conduct even without a wire.
            List<Integer> bits = points.computeIfAbsent(at, k -> {
                List<Integer> nets = new ArrayList<>();
                for (int i = 0; i < width; i++) nets.add(nextBit++);
                return nets;
            });
            if (bits.size() != width) throw new IllegalArgumentException("同点端口的位宽不同");
            return bits;
        }
        if (!bundle.isValid() || bundle.threads == null || bundle.threads.length != width)
            throw new IllegalArgumentException("端口连接或位宽尚未确定");
        List<Integer> bits = new ArrayList<>();
        for (WireThread thread : bundle.threads)
            bits.add(threads.computeIfAbsent(thread.find(), k -> nextBit++));
        return bits;
    }
}
