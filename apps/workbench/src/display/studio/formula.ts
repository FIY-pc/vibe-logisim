export type Input = { name: string; width: number };
export type Values = Readonly<Record<string, string | null | undefined>>;
export type Scalar = number | string;
type Evaluate = (values: Values) => number;
export type InputRef = {
  name: string;
  high: number;
  low: number;
  /** Half-open range in the original source, including the bit selection. */
  start: number;
  end: number;
};
export type Formula = { evaluate: Evaluate; refs: InputRef[] };

export class MissingInput extends Error {
  input: string;
  constructor(input: string, position: number) {
    super("第 " + position + " 个字符，未定义输入 " + input);
    this.input = input;
  }
}

/** A declared input can have no sample yet, even in a valid drawing. */
export class UnavailableInput extends Error {}

export function validInputName(name: string) {
  return /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(name);
}

function checked(n: number) {
  if (!Number.isFinite(n) || Math.abs(n) > Number.MAX_SAFE_INTEGER)
    throw new Error("数值超出可计算范围");
  return n;
}

function read(
  values: Values,
  { name, width }: Input,
  high: number,
  low: number,
) {
  const bits = Object.hasOwn(values, name) ? values[name] : null;
  if (bits == null || bits === "-")
    throw new UnavailableInput(`${name} 暂无输入`);
  if (typeof bits !== "string" || bits.length !== width)
    throw new Error(`${name} 应为 ${width} 位`);
  const part = bits.slice(width - high - 1, width - low);
  if (part.includes("E")) throw new Error(`${name} 输入错误（E）`);
  if (!/^[01]+$/.test(part)) throw new Error(`${name} 输入含未知位`);
  return Number.parseInt(part, 2);
}

const precedence = [
  ["||"],
  ["&&"],
  ["==", "!="],
  [">", ">=", "<", "<="],
  ["+", "-"],
  ["*", "/", "%"],
];

function binary(left: Evaluate, op: string, right: Evaluate): Evaluate {
  return (values) => {
    const a = left(values);
    if (op === "&&") return Number(Boolean(a && right(values)));
    if (op === "||") return Number(Boolean(a || right(values)));
    const b = right(values);
    if ((op === "/" || op === "%") && !b) throw new Error("除数不能为零");
    switch (op) {
      case "+":
        return checked(a + b);
      case "-":
        return checked(a - b);
      case "*":
        return checked(a * b);
      case "/":
        return checked(a / b);
      case "%":
        return checked(a % b);
      case "==":
        return Number(a === b);
      case "!=":
        return Number(a !== b);
      case "<":
        return Number(a < b);
      case "<=":
        return Number(a <= b);
      case ">":
        return Number(a > b);
      case ">=":
        return Number(a >= b);
      default:
        throw new Error(`未知运算符 ${op}`);
    }
  };
}

// Parse all branches and collect their dependencies, but only read the active
// ones. No property access, function calls or persistent state in this grammar.
export function compile(
  value: Scalar,
  inputs: readonly Input[],
  offset = 0,
): Formula {
  const refs: InputRef[] = [];
  if (typeof value === "number") {
    const n = checked(value);
    return { evaluate: () => n, refs };
  }
  if (typeof value !== "string") throw new Error("请填写数值或公式");
  const valueLength = value.length;
  if (valueLength > 4096) throw new Error("公式过长");
  const tokens = [
    ...value.matchAll(
      /[\p{L}_][\p{L}\p{N}_]*|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[<>=!]=|&&|\|\||\S/gu,
    ),
  ];
  if (!tokens.length) throw new Error("请填写数值或公式");
  if (tokens.length > 256) throw new Error("公式过于复杂");
  let cursor = 0;
  const peek = () => tokens[cursor]?.[0] ?? "";
  function fail(reason: string): never {
    throw new Error(
      `第 ${offset + (tokens[cursor]?.index ?? valueLength) + 1} 个字符，${reason}`,
    );
  }
  function take(expected: string) {
    if (peek() !== expected) return false;
    cursor++;
    return true;
  }
  function expect(expected: string) {
    if (!take(expected)) fail(`缺少 ${expected}`);
  }
  function bit() {
    if (!/^\d+$/.test(peek())) fail("位号应为非负整数");
    return Number(tokens[cursor++][0]);
  }
  function operand(): Evaluate {
    if (take("(")) {
      const inner = expression();
      expect(")");
      return inner;
    }
    if (take("+")) return operand();
    if (take("-")) {
      const arg = operand();
      return (values) => -arg(values);
    }
    if (take("!")) {
      const arg = operand();
      return (values) => Number(!arg(values));
    }
    const token = peek();
    if (/^[.\d]/.test(token) && token !== ".") {
      const n = checked(Number(token));
      cursor++;
      return () => n;
    }
    if (!validInputName(token)) fail("需要数值、输入名或括号");
    const input = inputs.find((item) => item.name === token);
    if (!input)
      throw new MissingInput(token, offset + tokens[cursor].index + 1);
    if (!Number.isInteger(input.width) || input.width < 1 || input.width > 32)
      fail(`${token} 的位宽应在 1 到 32 之间`);
    const start = tokens[cursor++].index;
    let high = input.width - 1,
      low = 0;
    if (take("[")) {
      high = bit();
      low = take(":") ? bit() : high;
      if (high < low || high >= input.width)
        fail(`${token} 只有 ${input.width} 位，位段应从高位写到低位`);
      expect("]");
    }
    const last = tokens[cursor - 1];
    refs.push({
      name: token,
      high,
      low,
      start: offset + start,
      end: offset + last.index + last[0].length,
    });
    return (values) => read(values, input, high, low);
  }
  function expression(min = 0): Evaluate {
    let left = operand();
    while (true) {
      const op = peek();
      const rank = precedence.findIndex((ops) => ops.includes(op));
      if (rank < min) break;
      cursor++;
      left = binary(left, op, expression(rank + 1));
    }
    if (min === 0 && take("?")) {
      const yes = expression();
      expect(":");
      const no = expression();
      return (values) => (left(values) ? yes(values) : no(values));
    }
    return left;
  }
  const evaluate = expression();
  if (peek()) fail(`无法识别 ${peek()}`);
  return { evaluate, refs };
}
