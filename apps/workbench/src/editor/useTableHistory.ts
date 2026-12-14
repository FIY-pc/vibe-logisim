import { useState } from "react";
import { tableDraft, type LogicFields } from "./logicDraft";
import { tableText } from "./logicTableText";

type Table = Pick<
  LogicFields,
  "inputs" | "outputs" | "columns" | "tableSource"
>;

/** Cell edits, pastes and whole-table replacements are draft history only.
 * Restoring the names with the values keeps the input order unambiguous. */
export function useTableHistory(
  fields: LogicFields,
  change: (patch: Partial<LogicFields>) => void,
) {
  const [past, setPast] = useState<Table[]>([]);
  const [future, setFuture] = useState<Table[]>([]);
  const { inputs, outputs, columns, tableSource } = fields;
  const current: Table = { inputs, outputs, columns, tableSource };
  const history = {
    commit(patch: Partial<Table>) {
      if (
        (patch.inputs ?? inputs) !== inputs ||
        (patch.outputs ?? outputs) !== outputs ||
        (patch.columns ?? columns) !== columns ||
        ("tableSource" in patch &&
          patch.tableSource?.text !== tableSource?.text)
      ) {
        setPast([...past.slice(-49), current]);
        setFuture([]);
      }
      change({ ...patch, mode: "table" });
    },
    undo: past.length
      ? () => {
          setPast(past.slice(0, -1));
          setFuture([...future, current]);
          change({ ...past.at(-1), mode: "table" });
        }
      : undefined,
    redo: future.length
      ? () => {
          setPast([...past, current]);
          setFuture(future.slice(0, -1));
          change({ ...future.at(-1), mode: "table" });
        }
      : undefined,
  };

  // Native textarea undo can restore a completely different schema (or
  // the empty editor). Reuse the matching snapshot, including its split.
  function restoreText(text: string, type?: string) {
    const undo = type === "historyUndo";
    if (!undo && type !== "historyRedo") return false;
    const target = undo ? past.at(-1) : future.at(-1);
    if (!target) return false;
    const previous =
      target.tableSource ?? tableText(tableDraft({ ...fields, ...target }));
    if (text !== previous.text) return false;
    if (undo) history.undo?.();
    else history.redo?.();
    return true;
  }
  return { ...history, restoreText };
}
