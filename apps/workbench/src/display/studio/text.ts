import { compile, type Input, type InputRef, type Values } from "./formula.ts";

type Render = (values: Values) => string;
const bases = { b: 2, o: 8, d: 10, x: 16 } as const;

function invalid(index: number, reason: string): never {
  throw new Error(`第 ${index + 1} 个字符，${reason}`);
}

function literal(token: string, index: number): string {
  try {
    return JSON.parse(token);
  } catch {
    invalid(index, "引号内的文字转义无效");
  }
}

export function compileText(source: string, inputs: readonly Input[]) {
  if (typeof source !== "string") throw new Error("文字内容应为字符串");
  const refs: InputRef[] = [];
  const parts: (string | Render)[] = [];
  let i = 0;
  function field(): Render {
    const start = ++i;
    let pending = 0,
      bits = false;
    // A colon within a slice or a numeric conditional belongs to the
    // formula. Only a trailing colon introduces a number format.
    for (; i < source.length; i++) {
      const c = source[i];
      if (c === "}") break;
      if (c === "{") invalid(i, "公式内不能嵌套花括号");
      if (c === "[") bits = true;
      if (c === "]") bits = false;
      if (c === "?") {
        if (/^\?\s*"/.test(source.slice(i))) break;
        pending++;
      }
      if (c === ":" && !bits) {
        if (!pending) break;
        pending--;
      }
    }
    if (i === source.length) invalid(start - 1, "缺少 }");
    const expr = source.slice(start, i);
    if (!expr.trim()) invalid(start, "请在花括号中填写输入名或公式");
    const f = compile(expr, inputs, start);
    refs.push(...f.refs);
    if (source[i] === "?") {
      const match =
        /^\?\s*("(?:[^"\\]|\\.)*")\s*:\s*("(?:[^"\\]|\\.)*")\s*\}/.exec(
          source.slice(i),
        );
      if (!match) invalid(i, '条件文字需要 ? "是" : "否"');
      const yes = literal(match[1], i),
        no = literal(match[2], i);
      i += match[0].length;
      return (values) => (f.evaluate(values) ? yes : no);
    }
    if (source[i] === "}") {
      i++;
      return (values) => String(f.evaluate(values));
    }
    const format = /^:(s?)(\d*)([bBoOdDxX])\s*\}/.exec(source.slice(i));
    if (!format) invalid(i, "格式应为 b、o、d 或 X，可在前面指定位数");
    const digits = Number(format[2] || 1);
    if (digits < 1 || digits > 64) invalid(i, "最少位数应为 1 至 64");
    const base = bases[format[3].toLowerCase() as keyof typeof bases];
    let range = 0;
    if (format[1]) {
      const ref = f.refs[0];
      if (
        f.refs.length !== 1 ||
        expr.trim() !== source.slice(ref.start, ref.end)
      )
        invalid(start, "有符号读数需要完整输入名或一个位段");
      range = 2 ** (ref.high - ref.low + 1);
    }
    i += format[0].length;
    return (values) => {
      let n = f.evaluate(values);
      if (range && n >= range / 2) n -= range;
      return (
        (n < 0 ? "-" : "") +
        Math.abs(n).toString(base).toUpperCase().padStart(digits, "0")
      );
    };
  }
  let start = 0;
  while (i < source.length) {
    const c = source[i];
    if (c !== "{" && c !== "}") {
      i++;
      continue;
    }
    if (start < i) parts.push(source.slice(start, i));
    if (source[i + 1] === c) {
      parts.push(c);
      i += 2;
    } else if (c === "{") parts.push(field());
    else invalid(i, "多余的 }，如需显示请写 }}");
    start = i;
  }
  if (start < i) parts.push(source.slice(start));
  return {
    refs,
    render(values: Values, fail?: (e: unknown) => void) {
      return parts
        .map((part) => {
          if (typeof part === "string") return part;
          try {
            return part(values);
          } catch (e) {
            fail?.(e);
            return "—";
          }
        })
        .join("");
    },
  };
}
