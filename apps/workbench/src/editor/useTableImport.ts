import { useState } from "react";
import type { LogicRead } from "../generated/LogicRead";
import { names, type LogicFields } from "./logicDraft";
import { blankPage } from "./logicEntry";
import { inspectTable, type TableSource } from "./parseLogicTable";
import { tableValues } from "./logicTableDraft";

// A pending import owns its name fields. It never mutates the original
// table, even during a failed paste, a mode switch or a pin selection.
export function useTableImport(
  fields: LogicFields,
  sheet: LogicRead | undefined,
  change: (patch: Partial<LogicFields>) => void,
) {
  const [source, setSource] = useState<TableSource>();
  const active = fields.mode === "table" && !!source;
  const result =
    active && source.text && sheet
      ? inspectTable(source, fields, fields.newPage ? blankPage : sheet)
      : undefined;
  const display = active
    ? {
        ...fields,
        inputs: result?.inputs ?? source.inputs ?? fields.inputs,
        outputs: result?.outputs ?? source.outputs ?? fields.outputs,
      }
    : fields;

  function edit(patch: Partial<LogicFields>) {
    if (active && (patch.inputs !== undefined || patch.outputs !== undefined)) {
      setSource({ ...source, ...patch });
      return;
    }
    change(patch);
  }

  function update(next: TableSource) {
    // Opening the editor invalidates pending previews, just like a grid edit.
    if (!source) change({});
    // Clearing a first paste must immediately release the manual editor.
    setSource(next.text || names(fields.outputs).length ? next : undefined);
  }

  function replacement() {
    if (!result?.edits) return;
    const { inputs, outputs, edits } = result;
    return {
      inputs,
      outputs,
      columns: tableValues(fields, names(inputs), edits),
    };
  }

  return {
    active,
    source,
    result,
    display,
    edit,
    update,
    replacement,
    clear: () => setSource(undefined),
  };
}
