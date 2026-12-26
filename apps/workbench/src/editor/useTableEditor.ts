import { useState } from "react";
import type { LogicRead } from "../../../../sdk/typescript/index.ts";
import { names, tableDraft, type LogicFields } from "./logicDraft";
import { blankPage } from "./logicEntry";
import { inspectTable, type TableSource } from "./parseLogicTable";
import {
  tableHeaderIssue,
  tableValues,
  type ColumnEdit,
} from "./logicTableDraft";
import { tableText, writeTable } from "./logicTableText";
import { useTableHistory } from "./useTableHistory";

type Pending = {
  source: TableSource;
  result?: ReturnType<typeof inspectTable>;
};

// A parsed table and its text always enter history together. Only unfinished
// typing can differ from the grid, and never reaches preview or the host.
export function useTableEditor(
  fields: LogicFields,
  sheet: LogicRead | undefined,
  change: (patch: Partial<LogicFields>) => void,
) {
  const history = useTableHistory(fields, change);
  const [pending, setPending] = useState<Pending>();
  const table = fields.mode === "table";
  const { inputs, outputs, tableSource } = fields;
  const grid = tableDraft(fields);
  const headerIssue = table && tableHeaderIssue(fields);
  // The blank page offers editable placeholders without making the
  // example layout a constraint on the first spreadsheet paste.
  const starter =
    !grid.outputs.length &&
    !grid.inputs.includes("Y") &&
    (fields.newPage || sheet?.blank) &&
    !fields.text.trim();
  const visible = starter
    ? tableDraft({
        ...fields,
        inputs: inputs.trim() || "A B",
        outputs: "Y",
        columns: {},
      })
    : grid;
  const source =
    pending?.source ??
    tableSource ??
    (table && !headerIssue && grid.outputs.length
      ? tableText(grid)
      : { text: "" });

  function parse(next: TableSource, destination = fields.newPage) {
    if (!sheet) return false;
    const result = next.text
      ? inspectTable(next, fields, destination ? blankPage : sheet)
      : undefined;
    if (!result?.edits) {
      setPending(
        next.text || grid.outputs.length ? { source: next, result } : undefined,
      );
      change({ newPage: destination });
      return false;
    }
    const { inputs, outputs, header, edits } = result;
    const left = names(inputs);
    const columns = tableValues(fields, left, edits);
    const format = { text: next.text, header, count: left.length };
    setPending(undefined);
    history.commit({
      inputs,
      outputs,
      columns,
      tableSource:
        next.inputs !== undefined || next.outputs !== undefined
          ? writeTable(
              format,
              tableDraft({ ...fields, inputs, outputs, columns }),
            )
          : format,
    });
    return true;
  }

  function edit(patch: Partial<LogicFields>) {
    const naming = patch.inputs !== undefined || patch.outputs !== undefined;
    if (table && pending && (naming || patch.newPage !== undefined)) {
      if (patch.newPage !== undefined) change(patch);
      parse(
        naming ? { ...pending.source, ...patch } : pending.source,
        patch.newPage,
      );
      return;
    }
    if (!table || !naming) return change(patch);
    const next = { ...fields, ...patch };
    const draft = tableDraft(next);
    // Renaming a column in place retains its data. Changing the layout or
    // reordering inputs deliberately selects a different set of keyed values.
    const before = [...grid.inputs, ...names(outputs)];
    const after = [...draft.inputs, ...names(next.outputs)];
    if (
      tableSource &&
      !tableHeaderIssue(next) &&
      grid.inputs.length === draft.inputs.length &&
      before.length === after.length &&
      after.every((name, i) => before[i] === name || !before.includes(name))
    ) {
      const columns = tableValues(
        fields,
        draft.inputs,
        grid.outputs.map((o, i) => [draft.outputs[i].name, o.column!]),
      );
      change({
        ...patch,
        columns,
        tableSource: writeTable(tableSource, tableDraft({ ...next, columns })),
      });
    } else change({ ...patch, tableSource: undefined });
  }

  function put(edits: ColumnEdit[]) {
    if (pending) return;
    const columns = tableValues(fields, visible.inputs, edits);
    const patch = {
      inputs: starter ? visible.inputs.join(" ") : inputs,
      outputs: starter ? "Y" : outputs,
      columns,
    };
    history.commit({
      ...patch,
      tableSource:
        tableSource &&
        writeTable(tableSource, tableDraft({ ...fields, ...patch })),
    });
  }

  return {
    ...history,
    grid,
    visible,
    headerIssue,
    source,
    put,
    edit,
    update(next: TableSource, type?: string) {
      if (!history.restoreText(next.text, type)) return parse(next);
      setPending(undefined);
      return true;
    },
    display:
      table && pending
        ? {
            ...fields,
            inputs: pending.source.inputs ?? (pending.result?.inputs || inputs),
            outputs:
              pending.source.outputs ?? (pending.result?.outputs || outputs),
          }
        : fields,
    pending: table ? pending : undefined,
    restore: () => setPending(undefined),
  };
}
