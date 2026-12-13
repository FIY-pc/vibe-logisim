package com.cburch.logisim.file;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.circuit.ExactRuntimeObserver;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.StdAttr;
import com.cburch.logisim.std.wiring.Clock;
import com.cburch.logisim.std.wiring.Pin;
import java.lang.reflect.Field;
import java.nio.file.Path;
import java.security.CodeSource;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * A run has fixed geometry, attributes and connections. Reuse only symbols
 * whose variable inputs to paintInstance are known on the two bundled builds.
 * Memories, nested circuits, third-party factories etc. still paint every frame.
 */
final class SymbolCache {
    private static CodeSource verifiedSource() {
        try {
            CodeSource source = Pin.class.getProtectionDomain().getCodeSource();
            String digest = CircuitSession.digest(Path.of(source.getLocation().toURI()));
            if (ExactRuntimeObserver.isKnownRuntime(digest)) return source;
        } catch (Exception | LinkageError unavailable) {
            // A custom runtime always gets a complete recording.
        }
        return null;
    }

    private static final CodeSource RUNTIME = verifiedSource();
    /** Verify the runtime while the session loads the circuit. */
    static void warmUp() { GATE.get(Pin.class); }

    private static final ClassValue<Boolean> GATE = new ClassValue<>() {
        @Override protected Boolean computeValue(Class<?> factory) {
            if (RUNTIME == null || factory.getClassLoader() != Pin.class.getClassLoader()
                    || !RUNTIME.equals(factory.getProtectionDomain().getCodeSource())) return false;
            if (!factory.getPackageName().equals("com.cburch.logisim.std.gates")) return false;
            return switch (factory.getSimpleName()) {
                case "NotGate", "AndGate", "NandGate", "OrGate", "NorGate", "XorGate",
                     "XnorGate", "OddParityGate", "EvenParityGate", "Buffer" -> true;
                default -> false;
            };
        }
    };

    // A pin can send a different value than the wire receives. A clock can
    // drive a shorted wire. Neither symbol can be keyed by its ports alone.
    private static Field field(Class<?> owner, String name) {
        if (RUNTIME == null) return null;
        try {
            Class<?> data = Class.forName(owner.getName() + "$" + owner.getSimpleName() + "State",
                    false, owner.getClassLoader());
            Field field = data.getDeclaredField(name);
            if (field.getType() == Value.class && field.trySetAccessible()) return field;
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
            // No state access: record normally.
        }
        return null;
    }

    private static final Field SENDING = field(Pin.class, "sending");
    private static final Field RECEIVING = field(Pin.class, "receiving");
    private static final Field CLOCK = field(Clock.class, "sending");

    // Keep recurring states (e.g. both phases of a clock) as well as unchanged
    // symbols. Bound both the number of records and their variable-sized strings.
    private static final int MAX_CHARS = 2 << 20;
    record Key(String id, String ports, Value sending, Value receiving) {}
    private final Map<Key, String> pictures = new LinkedHashMap<>(256, .75f, true);
    private int chars;

    Key key(Component component, CircuitState state, String id, Map<String, String> values) {
        Class<?> factory = component.getFactory().getClass();
        if (GATE.get(factory)) return new Key(id, values.get(id), null, null);
        try {
            if (factory == Pin.class && SENDING != null && RECEIVING != null) {
                Object data = state.getData(component);
                if (data == null) return null;
                Value sent = (Value) SENDING.get(data), received = (Value) RECEIVING.get(data);
                // Pin.getState also initialises data and adjusts width. Let it do so.
                int width = component.getAttributeSet().getValue(StdAttr.WIDTH).getWidth();
                if (sent.getWidth() == width && received.getWidth() == width)
                    return new Key(id, values.get(id), sent, received);
            } else if (factory == Clock.class && CLOCK != null) {
                Object data = state.getData(component);
                if (data == null) return null;
                Value sent = (Value) CLOCK.get(data);
                if (sent == Value.FALSE || sent == Value.TRUE)
                    return new Key(id, values.get(id), sent, null);
            }
        } catch (IllegalAccessException | RuntimeException | LinkageError unavailable) {
            // A failed lookup cannot prevent sampling or omit a component.
        }
        return null;
    }

    String get(Key key) { return pictures.get(key); }

    void remember(Key key, String ops) {
        int size = key.ports().length() + ops.length();
        if (size > MAX_CHARS / 8) return;
        while (pictures.size() >= 8192 || chars + size > MAX_CHARS) {
            var oldest = pictures.entrySet().iterator();
            var entry = oldest.next();
            chars -= entry.getKey().ports().length() + entry.getValue().length();
            oldest.remove();
        }
        pictures.put(key, ops);
        chars += size;
    }
}
