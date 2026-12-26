package com.cburch.logisim.std.io;

import com.cburch.logisim.circuit.CircuitState;
import com.cburch.logisim.comp.Component;
import com.cburch.logisim.data.AttributeSet;
import com.cburch.logisim.data.Value;

/** Without persistence each column is exactly its settled input word.
 * A multiplexed or persistent display cannot be reconstructed this way. */
public final class StudioMatrix {
    private StudioMatrix() {}

    public static String rows(Component c, CircuitState state) {
        if (!(c.getFactory() instanceof DotMatrix)) return "unsupported";
        AttributeSet a = c.getAttributeSet();
        if (a.getValue(DotMatrix.ATTR_INPUT_TYPE) != DotMatrix.INPUT_COLUMN
                || a.getValue(DotMatrix.ATTR_PERSIST) != 0) return "unsupported";
        int n = a.getValue(DotMatrix.ATTR_MATRIX_ROWS);
        int m = a.getValue(DotMatrix.ATTR_MATRIX_COLS);
        Value[] columns = new Value[m];
        for (int x = 0; x < m; x++) {
            columns[x] = state.getValue(c.getEnd(x).getLocation());
            if (columns[x].getWidth() != n) return "unsupported";
        }
        StringBuilder result = new StringBuilder("matrix");
        for (int y = n - 1; y >= 0; y--) {
            result.append(' ');
            for (Value column : columns) result.append(column.get(y).toDisplayString(2));
        }
        return result.toString();
    }
}
