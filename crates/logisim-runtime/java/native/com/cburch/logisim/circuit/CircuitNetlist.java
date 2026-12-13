package com.cburch.logisim.circuit;

import com.cburch.logisim.comp.Component;
import com.cburch.logisim.comp.EndData;
import com.cburch.logisim.data.Attribute;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.Location;
import com.cburch.logisim.file.LogisimFile;
import java.nio.charset.StandardCharsets;
import java.util.*;

/**
 * Read-only input to the isolated evaluator. Resolve bits on the loaded
 * circuit, after WireRepair, including splitters and tunnels. Numbers are
 * local to one sheet in one reply. No geometry or text is written back.
 */
public final class CircuitNetlist {
    private final Circuit circuit;
    private final DocumentIds.Sheet sheet;
    private final Map<WireThread, Integer> threads = new IdentityHashMap<>();
    private final Map<Location, List<Integer>> points = new HashMap<>();
    private int nextBit;

    private CircuitNetlist(Circuit circuit, DocumentIds ids) {
        this.circuit = circuit;
        sheet = ids.sheet(circuit);
    }

    public static byte[] read(LogisimFile file, DocumentIds ids, String name, String digest) {
        Circuit circuit = file.getCircuit(name);
        if (circuit == null) throw new IllegalArgumentException("找不到电路");
        Map<String, Object> result = new LinkedHashMap<>();
        result.put("runtimeVersion", String.valueOf(com.cburch.logisim.Main.VERSION));
        result.put("runtimeJarSha256", digest);
        result.put("components", new CircuitNetlist(circuit, ids).components());
        StringBuilder out = new StringBuilder();
        ExactRuntimeObserver.Json.writeCompact(result, out);
        return out.toString().getBytes(StandardCharsets.UTF_8);
    }

    private List<Object> components() {
        circuit.wires.ensureComputed();
        Set<WidthIncompatibilityData> errors = circuit.getWidthIncompatibilityData();
        if (errors != null && !errors.isEmpty()) throw new IllegalArgumentException("电路有位宽冲突");
        List<Object> result = new ArrayList<>();
        for (Component part : circuit.getNonWires()) {
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("id", sheet.id(part));
            item.put("factory", part.getFactory().getClass().getName());
            item.put("name", part.getFactory().getName());
            Map<String, String> attrs = new LinkedHashMap<>();
            AttributeSet attributes = part.getAttributeSet();
            for (Attribute<?> attr : attributes.getAttributes())
                attrs.put(attr.getName(), standard(attributes, attr));
            item.put("attrs", attrs);
            List<Object> ends = new ArrayList<>();
            for (int i = 0; i < part.getEnds().size(); i++) {
                EndData end = part.getEnd(i);
                Map<String, Object> port = new LinkedHashMap<>();
                NativePortSemantics.putDirection(port, part, i);
                port.put("bits", bits(end.getLocation(), end.getWidth().getWidth()));
                ends.add(port);
            }
            item.put("ends", ends);
            result.add(item);
        }
        return result;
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
