import type { LogicDraft } from "../../../../sdk/typescript/index.ts";
import type { LogicFields } from "./logicDraft";

type Format = NonNullable<LogicFields["tableSource"]>;

/** A hand-built grid uses a spreadsheet-friendly representation. */
export function tableText({ inputs, outputs }: LogicDraft): Format {
  const count = inputs.length;
  if (!outputs.length || count > 10 || outputs.length > 8)
    return { text: "", count, header: true };
  const lines = [[...inputs, ...outputs.map((o) => o.name)].join("\t")];
  for (let i = 0; i < 2 ** count; i++) {
    const bits = count ? i.toString(2).padStart(count, "0") : "";
    lines.push([...bits, ...outputs.map((o) => o.column![i])].join("\t"));
  }
  return { text: lines.join("\n"), count, header: true };
}

/** Only called for a validated source with the same column layout. Every
 * data cell has exactly one bit. Leave whitespace, quotes, case of unedited
 * cells and row order alone, including in a sorted spreadsheet selection. */
export function writeTable(source: Format, { inputs, outputs }: LogicDraft) {
  const labels = [...inputs, ...outputs.map((o) => o.name)];
  const text = source.text
    .split("\n")
    .map((line, index) => {
      let i = 0;
      if (!index && source.header)
        return line.replace(/[^\s,"]+/gu, () => labels[i++]);
      let address = 0;
      return line.replace(/[01xX]/g, (cell) => {
        const column = i++ - inputs.length;
        if (column < 0) {
          address = address * 2 + Number(cell);
          return cell;
        }
        const next = outputs[column].column![address];
        return next === cell.toLowerCase() ? cell : next;
      });
    })
    .join("\n");
  return { ...source, text };
}

// The caller supplies validated data. Match the input prefix, not a
// physical row number, even when each bit is quoted separately.
export function sourceRow(
  text: string,
  count: number,
  row: number,
  header: boolean,
) {
  const bits = row.toString(2).padStart(count, "0");
  return text
    .split("\n")
    .findIndex(
      (line, i) =>
        (!header || i > 0) && line.replace(/[^01xX]/g, "").startsWith(bits),
    );
}
