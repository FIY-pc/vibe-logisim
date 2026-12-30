package vibe.peripherals;

import com.cburch.logisim.data.Value;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** The panel's bounded scalar and label language. No executable script engine.
 * Each compiled expression reads the current samples, including only the bits
 * and conditional branches actually selected by the expression. */
final class Formula {
    private static final Pattern TOKEN = Pattern.compile(
        "[\\p{L}_][\\p{L}\\p{N}_]*|(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?|[<>=!]=|&&|\\|\\||\\S");
    private static final Pattern FORMAT = Pattern.compile(":(s?)(\\d*)([bBoOdDxX])\\s*\\}");
    private static final double LIMIT = 9007199254740991d;
    private static final String[][] OPS = {
        {"||"}, {"&&"}, {"==", "!="}, {">", ">=", "<", "<="}, {"+", "-"}, {"*", "/", "%"}
    };
    private final Map<String, Input> inputs = new HashMap<>();
    private final Map<String, Scalar> expressions = new ConcurrentHashMap<>();
    private final Map<String, Caption> captions = new ConcurrentHashMap<>();

    private interface Scalar { double read(Value[] values); }
    private interface Caption { String read(Value[] values); }

    private static final class Input implements Scalar {
        final int index, width, high, low;
        Input(int index, int width, int high, int low) {
            if (low < 0 || low > high || high >= width) throw new IllegalArgumentException("bit range");
            this.index = index;
            this.width = width;
            this.high = high;
            this.low = low;
        }

        @Override public double read(Value[] values) {
            Value word = values[index];
            if (word == null || word.getWidth() != width) throw new IllegalArgumentException("no signal");
            long number = 0;
            for (int i = high; i >= low; --i) {
                Value bit = word.get(i);
                if (!bit.isFullyDefined()) throw new IllegalArgumentException("unknown bit");
                number = (number << 1) | bit.toIntValue();
            }
            return number;
        }
    }

    void add(String name, int index, int width) {
        if (inputs.put(name, new Input(index, width, width - 1, 0)) != null)
            throw new IllegalArgumentException("duplicate input");
    }

    private static double checked(double value) {
        if (!Double.isFinite(value) || Math.abs(value) > LIMIT) throw new IllegalArgumentException("range");
        return value;
    }

    double number(JsonElement field, Value[] values) {
        if (field.getAsJsonPrimitive().isNumber()) return checked(field.getAsDouble());
        return expressions.computeIfAbsent(field.getAsString(), key -> {
            Parser p = new Parser(key);
            Scalar expr = p.expression(0);
            if (!p.peek.isEmpty()) throw new IllegalArgumentException("trailing tokens");
            return expr;
        }).read(values);
    }

    double optional(JsonObject field, String key, Value[] values, double fallback) {
        return field.has(key) ? number(field.get(key), values) : fallback;
    }

    String caption(String source, Value[] values) {
        return captions.computeIfAbsent(source, this::compileText).read(values);
    }

    private static Scalar binary(Scalar left, String op, Scalar right) {
        return values -> {
            double a = left.read(values);
            if (op.equals("&&")) return a != 0 && right.read(values) != 0 ? 1 : 0;
            if (op.equals("||")) return a != 0 || right.read(values) != 0 ? 1 : 0;
            double b = right.read(values);
            switch (op) {
                case "+": return checked(a + b);
                case "-": return checked(a - b);
                case "*": return checked(a * b);
                case "/": return checked(a / b);
                case "%": return checked(a % b);
                case "==": return a == b ? 1 : 0;
                case "!=": return a != b ? 1 : 0;
                case ">": return a > b ? 1 : 0;
                case "<": return a < b ? 1 : 0;
                case ">=": return a >= b ? 1 : 0;
                case "<=": return a <= b ? 1 : 0;
                default: throw new IllegalArgumentException("operator");
            }
        };
    }

    private final class Parser {
        final Matcher matcher;
        String peek;
        int count;

        Parser(String source) {
            if (source.length() > 4096) throw new IllegalArgumentException("expression length");
            matcher = TOKEN.matcher(source);
            next();
        }

        String next() {
            String old = peek;
            if (++count > 257) throw new IllegalArgumentException("token count");
            peek = matcher.find() ? matcher.group() : "";
            return old;
        }

        boolean take(String token) {
            if (!token.equals(peek)) return false;
            next();
            return true;
        }

        void expect(String token) {
            if (!take(token)) throw new IllegalArgumentException("expected " + token);
        }

        Scalar operand() {
            if (take("(")) {
                Scalar result = expression(0);
                expect(")");
                return result;
            }
            if (take("+")) return operand();
            if (take("-")) {
                Scalar v = operand();
                return values -> -v.read(values);
            }
            if (take("!")) {
                Scalar v = operand();
                return values -> v.read(values) == 0 ? 1 : 0;
            }
            String word = next();
            Input pin = inputs.get(word);
            if (pin == null) {
                double constant = checked(Double.parseDouble(word));
                return values -> constant;
            }
            if (!take("[")) return pin;
            int high = Integer.parseInt(next());
            int low = take(":") ? Integer.parseInt(next()) : high;
            expect("]");
            return new Input(pin.index, pin.width, high, low);
        }

        Scalar expression(int rank) {
            if (rank == OPS.length) return operand();
            Scalar left = expression(rank + 1);
            boolean more;
            do {
                more = false;
                for (String op : OPS[rank]) {
                    if (take(op)) {
                        left = binary(left, op, expression(rank + 1));
                        more = true;
                        break;
                    }
                }
            } while (more);
            if (rank != 0 || !take("?")) return left;
            Scalar test = left, yes = expression(0);
            expect(":");
            Scalar no = expression(0);
            return values -> test.read(values) != 0 ? yes.read(values) : no.read(values);
        }
    }

    private static String decimal(double n) {
        if (n == (long) n) return Long.toString((long) n);
        return BigDecimal.valueOf(n).stripTrailingZeros().toString().replace('E', 'e');
    }

    private static String format(double n, long range, int base, int digits) {
        if (range != 0 && n >= range / 2.0) n -= range;
        double absolute = Math.abs(n);
        String number;
        if (base == 10) number = decimal(absolute);
        else {
            StringBuilder out = new StringBuilder(Long.toString((long) absolute, base));
            double remainder = absolute - (long) absolute;
            if (remainder > 0) out.append('.');
            while (remainder > 0) {
                remainder *= base;
                out.append(Character.forDigit((int) remainder, base));
                remainder -= (int) remainder;
            }
            number = out.toString().toUpperCase(Locale.ROOT);
        }
        StringBuilder result = new StringBuilder(n < 0 ? "-" : "");
        for (int i = number.length(); i < digits; ++i) result.append('0');
        return result.append(number).toString();
    }

    private final class Field {
        final String source;
        int pos;
        Field(String source, int pos) {
            this.source = source;
            this.pos = pos;
        }

        void space() {
            while (pos < source.length() && Character.isWhitespace(source.charAt(pos))) pos++;
        }

        void expect(char c) {
            space();
            if (source.charAt(pos++) != c) throw new IllegalArgumentException("label");
        }

        String quoted() {
            space();
            int start = pos;
            expect('"');
            while (source.charAt(pos) != '"') {
                if (source.charAt(pos++) == '\\') pos++;
            }
            return JsonParser.parseString(source.substring(start, ++pos)).getAsString();
        }

        Caption compile() {
            int pending = 0, start = pos;
            boolean bits = false;
            while (source.charAt(pos) != '}') {
                char c = source.charAt(pos++);
                if (c == '[') bits = true;
                if (c == ']') bits = false;
                if (c == '?') {
                    int question = pos - 1;
                    space();
                    if (source.charAt(pos) == '"') {
                        pos = question;
                        break;
                    }
                    pending++;
                }
                if (c == ':' && !bits) {
                    if (pending == 0) {
                        pos--;
                        break;
                    }
                    pending--;
                }
            }
            Parser p = new Parser(source.substring(start, pos));
            Scalar expr = p.expression(0);
            if (!p.peek.isEmpty()) throw new IllegalArgumentException("label expression");
            if (source.charAt(pos) == '?') {
                pos++;
                String yes = quoted();
                expect(':');
                String no = quoted();
                expect('}');
                return values -> expr.read(values) != 0 ? yes : no;
            }
            if (source.charAt(pos) == '}') {
                pos++;
                return values -> decimal(expr.read(values));
            }
            Matcher m = FORMAT.matcher(source).region(pos, source.length());
            if (!m.lookingAt()) throw new IllegalArgumentException("format");
            pos = m.end();
            int digits = m.group(2).isEmpty() ? 1 : Integer.parseInt(m.group(2));
            if (digits < 1 || digits > 64) throw new IllegalArgumentException("padding");
            int base = new int[] {2, 8, 10, 16}["bodx".indexOf(Character.toLowerCase(m.group(3).charAt(0)))];
            long range = 0;
            if (!m.group(1).isEmpty()) {
                if (!(expr instanceof Input)) throw new IllegalArgumentException("signed expression");
                Input input = (Input) expr;
                range = 1L << (input.high - input.low + 1);
            }
            long signedRange = range;
            return values -> format(expr.read(values), signedRange, base, digits);
        }
    }

    private Caption compileText(String source) {
        List<Caption> parts = new ArrayList<>();
        int start = 0;
        for (int i = 0; i < source.length();) {
            char c = source.charAt(i++);
            if (c != '{' && c != '}') continue;
            String literal = source.substring(start, i - 1);
            parts.add(values -> literal);
            if (i < source.length() && source.charAt(i) == c) {
                parts.add(values -> String.valueOf(c));
                i++;
            } else if (c == '{') {
                Field f = new Field(source, i);
                parts.add(f.compile());
                i = f.pos;
            } else throw new IllegalArgumentException("closing brace");
            start = i;
        }
        String tail = source.substring(start);
        return values -> {
            StringBuilder out = new StringBuilder();
            for (Caption part : parts) {
                try {
                    out.append(part.read(values));
                } catch (IllegalArgumentException unknown) {
                    out.append('—');
                }
            }
            return out.append(tail).toString();
        };
    }
}
