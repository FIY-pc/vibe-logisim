// Shared by the native simulation bridge and the standalone Java 8 library.
package vibe.peripherals;

import com.cburch.logisim.data.Value;
import com.cburch.logisim.instance.InstanceData;
import com.cburch.logisim.instance.InstanceState;
import java.util.Arrays;

/** Immutable device definition. The mutable words and clock history belong
 * to one physical instance. No painting or frame requests are needed to write. */
public final class Vram {
    public final boolean text;
    public final int cols, rows, bits;
    private final int addressBits, digits;
    private final Frame blank;

    public Vram(String kind, int cols, int rows, int bits) {
        text = "text".equals(kind);
        boolean valid = text
            ? (cols == 32 && rows == 16 || (cols == 40 || cols == 80) && rows == 25)
                && (bits == 8 || bits == 16)
            : "pixel".equals(kind) && (cols == 32 && rows == 32 || cols == 64 && rows == 64
                || cols == 128 && (rows == 64 || rows == 96))
                && (bits == 1 || bits == 4 || bits == 8 || bits == 16);
        if (!valid) throw new IllegalArgumentException("Invalid screen format");
        this.cols = cols;
        this.rows = rows;
        this.bits = bits;
        addressBits = Integer.SIZE - Integer.numberOfLeadingZeros(cols * rows - 1);
        digits = (bits + 3) / 4;
        blank = new Frame(null);
    }

    public int width(int port) {
        return port == 0 ? addressBits : port == 1 ? bits : 1;
    }

    /** Only materialize a frame on demand. Keep immutable data across
     * repeated reads and while Swing paints beside the simulator thread. */
    public final class Frame {
        private final short[] words;
        private String encoded;

        private Frame(short[] words) { this.words = words; }

        public int word(int index) { return words == null ? 0 : words[index] & 0xffff; }

        public synchronized String hex() {
            if (encoded == null) {
                char[] result = new char[cols * rows * digits];
                if (words == null) Arrays.fill(result, '0');
                else for (int i = 0; i < words.length; i++) {
                    int word = word(i);
                    for (int j = digits - 1; j >= 0; j--) {
                        result[i * digits + j] = "0123456789abcdef".charAt(word & 15);
                        word >>>= 4;
                    }
                }
                encoded = new String(result);
            }
            return encoded;
        }
    }

    public static final class Memory implements InstanceData {
        private boolean low;
        private short[] words;
        private Frame frame;

        @Override public synchronized Memory clone() {
            Memory copy = new Memory();
            copy.low = low;
            copy.words = words == null ? null : words.clone();
            copy.frame = frame;
            return copy;
        }
    }

    public Frame frame(Memory m) {
        if (m == null) return blank;
        synchronized (m) {
            if (m.words == null) return blank;
            if (m.frame == null) m.frame = new Frame(m.words.clone());
            return m.frame;
        }
    }

    /** Called at actual component propagation time, before a register on
     * this edge has published its next address or data. An unknown clock
     * breaks the edge, even if it becomes known-high on the next event. */
    public boolean propagate(InstanceState state, Memory m) {
        synchronized (m) {
            Value clock = state.getPort(3);
            boolean rising = m.low && Value.TRUE.equals(clock);
            m.low = Value.FALSE.equals(clock);
            if (state.isPortConnected(4)) {
                Value clear = state.getPort(4);
                if (Value.TRUE.equals(clear)) {
                    boolean changed = m.words != null;
                    m.words = null;
                    m.frame = null;
                    return changed;
                }
                if (!Value.FALSE.equals(clear)) return false;
            }
            if (!rising || !Value.TRUE.equals(state.getPort(2))) return false;
            Value address = state.getPort(0), data = state.getPort(1);
            if (address.getWidth() != addressBits || !address.isFullyDefined()
                    || data.getWidth() != bits || !data.isFullyDefined()) return false;
            int index = address.toIntValue();
            if (index < 0 || index >= cols * rows) return false;
            short word = (short) data.toIntValue();
            if (word == (m.words == null ? 0 : m.words[index])) return false;
            if (m.words == null) m.words = new short[cols * rows];
            m.words[index] = word;
            m.frame = null;
            return true;
        }
    }
}
