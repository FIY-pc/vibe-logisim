import { assignedNames } from "./logicDraft";

interface Range {
  from: number;
  to: number;
}

export function lineAt(text: string, { from, to }: Range) {
  const start = text.slice(0, from).lastIndexOf("\n") + 1;
  const next = text.indexOf("\n", to);
  const end = next < 0 ? text.length : next;
  return { start, end, line: text.slice(start, end) };
}

export function assignedEnd(text: string, name: string) {
  let start = 0;
  for (const line of text.split("\n")) {
    if (line.match(/^[ \t]*([\p{L}][\p{L}\p{N}_]*)\s*[=＝]/u)?.[1] === name)
      return start + line.length;
    start += line.length + 1;
  }
}

export function availableReferences(text: string, start: number) {
  const defined = text
    .slice(0, start)
    .split("\n")
    .filter((line) => /[=＝]\s*\S/u.test(line));
  return [...assignedNames(defined.join("\n"))];
}

// Preserve the rest of the draft. Use an empty line in place, even when
// inserting an assignment above already written equations.
export function insertName(
  text: string,
  range: Range,
  token: string,
  output: boolean,
) {
  const { from, to } = range;
  if (output) {
    const { start, end, line } = lineAt(text, range);
    const insert = token + " = ";
    if (!line.trim() || (from === to && token.startsWith(line.trim())))
      return { from: start, to: end, insert };
    if (to > from && start === from && end === to) return { from, to, insert };
    const at = text.trimEnd().length;
    return { from: at, to: text.length, insert: (at ? "\n" : "") + insert };
  }
  // Adjacent operands imply AND. Write the operator explicitly so two
  // chips never turn into a single, unrelated signal name.
  const left = text.slice(0, from);
  const right = text.slice(to);
  if (/^ [&|^] $/.test(token)) {
    const before = /[ \t]$/.test(left) ? "" : " ";
    const after = /^[ \t]/.test(right) ? "" : " ";
    const insert = before + token.trim() + after;
    return { from, to, insert, caret: from + insert.length + (after ? 0 : 1) };
  }
  const joinLeft =
    /^[\p{L}!]/u.test(token) && /[\p{L}\p{N}_)'][ \t]*$/u.test(left);
  const joinRight =
    /^\p{L}/u.test(token) && /^[ \t]*[\p{L}\p{N}_(]/u.test(right);
  const prefix = (joinLeft ? " & " : "") + token;
  return {
    from,
    to,
    insert: prefix + (joinRight ? " & " : ""),
    caret: from + prefix.length,
  };
}
