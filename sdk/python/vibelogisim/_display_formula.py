"""Static checks for studio/formula.ts and studio/text.ts. Never evaluate user input."""
import json
import re

# JavaScript counts UTF-16 units, has ASCII decimal digits, and treats FEFF
# (but not 0085 or 001C-001F) as whitespace.
SPACE = "\t\n\v\f\r \xa0\ufeff\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
MAX_INTEGER = 2**53 - 1
_TOKEN = re.compile(r"(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?|[<>=!]=|&&|\|\||.", re.DOTALL)
_BINARY = {"+", "-", "*", "/", "%", ">", ">=", "<", "<=", "==", "!=", "&&", "||"}

# Python 3.10 ships Unicode 13. Include letters and numbers added through
# Unicode 17 so a name accepted by the editor also works on older Pythons.
_LETTERS = re.compile(
    r"[\u0870-\u0887\u0889-\u088f\u08b5\u08c8-\u08c9\u0c5c-\u0c5d\u0cdc-\u0cdd\u170d\u171f"
    r"\u1b4c\u1c89-\u1c8a\u2c2f\u2c5f\u9ffd-\u9fff\ua7c0-\ua7c1\ua7cb-\ua7dc\ua7f1-\ua7f4"
    r"\U00010570-\U0001057a\U0001057c-\U0001058a\U0001058c-\U00010592\U00010594-\U00010595"
    r"\U00010597-\U000105a1\U000105a3-\U000105b1\U000105b3-\U000105b9\U000105bb-\U000105bc"
    r"\U000105c0-\U000105f3\U00010780-\U00010785\U00010787-\U000107b0\U000107b2-\U000107ba"
    r"\U00010940-\U00010959\U00010d4a-\U00010d65\U00010d6f-\U00010d85\U00010ec2-\U00010ec7"
    r"\U00010f70-\U00010f81\U00011071-\U00011072\U00011075\U0001123f-\U00011240"
    r"\U00011380-\U00011389\U0001138b\U0001138e\U00011390-\U000113b5\U000113b7\U000113d1\U000113d3"
    r"\U00011740-\U00011746\U00011ab0-\U00011abf\U00011bc0-\U00011be0\U00011db0-\U00011ddb"
    r"\U00011f02\U00011f04-\U00011f10\U00011f12-\U00011f33\U00012f90-\U00012ff0\U0001342f"
    r"\U00013441-\U00013446\U00013460-\U000143fa\U00016100-\U0001611d\U00016a70-\U00016abe"
    r"\U00016d40-\U00016d6c\U00016ea0-\U00016eb8\U00016ebb-\U00016ed3\U00016ff2-\U00016ff3"
    r"\U000187f8-\U000187ff\U00018cff\U00018d09-\U00018d1e\U00018d80-\U00018df2"
    r"\U0001aff0-\U0001aff3\U0001aff5-\U0001affb\U0001affd-\U0001affe\U0001b11f-\U0001b122"
    r"\U0001b132\U0001b155\U0001df00-\U0001df1e\U0001df25-\U0001df2a\U0001e030-\U0001e06d"
    r"\U0001e290-\U0001e2ad\U0001e4d0-\U0001e4eb\U0001e5d0-\U0001e5ed\U0001e5f0"
    r"\U0001e6c0-\U0001e6de\U0001e6e0-\U0001e6e2\U0001e6e4-\U0001e6e5\U0001e6e7-\U0001e6ed"
    r"\U0001e6f0-\U0001e6f4\U0001e6fe-\U0001e6ff\U0001e7e0-\U0001e7e6\U0001e7e8-\U0001e7eb"
    r"\U0001e7ed-\U0001e7ee\U0001e7f0-\U0001e7fe\U0002a6de-\U0002a6df\U0002b735-\U0002b73f"
    r"\U0002cea2-\U0002cead\U0002ebf0-\U0002ee5d\U00031350-\U00033479]"
)
_NUMBERS = re.compile(
    r"[\U00010d40-\U00010d49\U000116d0-\U000116e3\U00011bf0-\U00011bf9\U00011de0-\U00011de9"
    r"\U00011f50-\U00011f59\U00016130-\U00016139\U00016ac0-\U00016ac9\U00016d70-\U00016d79"
    r"\U00016ff4-\U00016ff6\U0001ccf0-\U0001ccf9\U0001d2c0-\U0001d2d3\U0001e4f0-\U0001e4f9"
    r"\U0001e5f1-\U0001e5fa]"
)


def units(text: str) -> int:
    return len(text.encode("utf-16-le", "surrogatepass")) // 2


def _letter(c: str) -> bool:
    return c == "_" or c.isalpha() or bool(_LETTERS.match(c))


def _part(c: str) -> bool:
    return _letter(c) or c.isnumeric() or bool(_NUMBERS.match(c))


def valid_name(name: str) -> bool:
    return 1 <= len(name) <= 64 and _letter(name[0]) and all(map(_part, name[1:]))


def _tokens(value):
    i = 0
    while i < len(value):
        start = i
        if value[i] in SPACE:
            i += 1
            continue
        if _letter(value[i]):
            i += 1
            while i < len(value) and _part(value[i]):
                i += 1
        else:
            i = _TOKEN.match(value, i).end()
        yield value[start:i], start


def _invalid(text, index, reason):
    raise ValueError(f"Character {units(text[:index]) + 1} · {reason}")


def _number(value):
    if not abs(value) <= MAX_INTEGER:
        raise ValueError("The number exceeds the supported range.")


def formula(value, inputs, *, text=None, offset=0):
    """Parse every branch. Return whether the entire formula is one input or slice."""
    if type(value) in (float, int):
        _number(value)
        return False
    if not isinstance(value, str):
        raise ValueError("Enter a number or formula.")
    if units(value) > 4096:
        raise ValueError("The formula exceeds 4096 UTF-16 code units.")
    tokens = list(_tokens(value))
    if not tokens:
        raise ValueError("Enter a number or formula.")
    if len(tokens) > 256:
        raise ValueError("The formula exceeds 256 tokens.")
    cursor = 0
    single = False
    tokens.append(("", len(value)))

    def fail(reason):
        _invalid(value if text is None else text, offset + tokens[cursor][1], reason)

    def take(token):
        nonlocal cursor
        if tokens[cursor][0] != token:
            return False
        cursor += 1
        return True

    def expect(token):
        if not take(token):
            fail(f"Missing {token}")

    def bit():
        nonlocal cursor
        token = tokens[cursor][0]
        if not token.isascii() or not token.isdigit():
            fail("Bit indices must be nonnegative integers.")
        cursor += 1
        return float(token)

    def operand():
        nonlocal cursor, single
        while tokens[cursor][0] in ("+", "-", "!"):
            cursor += 1
        if take("("):
            expression()
            expect(")")
            return
        token = tokens[cursor][0]
        if token and token[0] in ".0123456789" and token != ".":
            _number(float(token))
            cursor += 1
            return
        if not valid_name(token):
            fail("Expected a number, an input name or a parenthesized expression.")
        if token not in inputs:
            fail(f"Undefined input {token}")
        start = cursor
        cursor += 1
        if take("["):
            high = bit()
            low = bit() if take(":") else high
            if high < low or high >= inputs[token]:
                fail(f"{token} has width {inputs[token]}. Specify bits from high to low within that width.")
            expect("]")
        single = start == 0 and cursor == len(tokens) - 1

    def expression():
        nonlocal cursor
        # Binary precedence affects the value, not the syntax. A ternary
        # consumes two complete expressions, including nested conditionals.
        operand()
        while tokens[cursor][0] in _BINARY:
            cursor += 1
            operand()
        if take("?"):
            expression()
            expect(":")
            expression()

    expression()
    if tokens[cursor][0]:
        fail(f"Unexpected token {tokens[cursor][0]}")
    return single


_GAP = f"[{SPACE}]*"
_QUOTE = r'("(?:[^"\\]|\\[^\n\r\u2028\u2029])*")'
_CHOICE = re.compile(r"\?" + _GAP + _QUOTE + _GAP + ":" + _GAP + _QUOTE + _GAP + "}")
_CHOICE_START = re.compile(r"\?" + _GAP + '"')
_FORMAT = re.compile(r":(s?)([0-9]*)([bBoOdDxX])" + _GAP + "}")


def content(text, inputs):
    if not isinstance(text, str):
        raise ValueError("Text content must be a string.")
    i = 0
    while i < len(text):
        if text[i] not in "{}":
            i += 1
            continue
        if text.startswith(text[i] * 2, i):
            i += 2
            continue
        if text[i] == "}":
            _invalid(text, i, "Unexpected }. Use }} for a literal closing brace.")
        i += 1
        start = i
        pending = 0
        bits = False
        while i < len(text) and text[i] != "}":
            c = text[i]
            if c == "{":
                _invalid(text, i, "Braces cannot be nested inside a formula.")
            if c in "[]":
                bits = c == "["
            if c == "?":
                if _CHOICE_START.match(text, i):
                    break
                pending += 1
            if c == ":" and not bits:
                if not pending:
                    break
                pending -= 1
            i += 1
        if i == len(text):
            _invalid(text, start - 1, "Missing }")
        expr = text[start:i]
        if not expr.strip(SPACE):
            _invalid(text, start, "Enter an input name or formula inside the braces.")
        single = formula(expr, inputs, text=text, offset=start)
        if text[i] == "}":
            i += 1
        elif text[i] == "?":
            match = _CHOICE.match(text, i)
            if not match:
                _invalid(text, i, 'Use ? "yes" : "no" for conditional text.')
            for literal in match.groups():
                try:
                    json.loads(literal)
                except ValueError:
                    _invalid(text, i, "Invalid escape sequence in quoted text.")
            i = match.end()
        else:
            match = _FORMAT.match(text, i)
            if not match:
                _invalid(text, i, "Use b, o, d or X, optionally preceded by a digit count.")
            if not 1 <= float(match[2] or 1) <= 64:
                _invalid(text, i, "The minimum digit count must be from 1 to 64.")
            if match[1] and not single:
                _invalid(text, start, "A signed value requires a single input name or bit slice.")
            i = match.end()
