import { useState } from "react";
import type { LogicFields } from "./logicDraft";

type Table = Pick<LogicFields, "inputs" | "outputs" | "columns">;

/** Cell edits, pastes and whole-table replacements are draft history only.
 * Restoring the names with the values keeps the input order unambiguous. */
export function useTableHistory(
  { inputs, outputs, columns }: LogicFields,
  change: (patch: Partial<LogicFields>) => void,
) {
  const [past, setPast] = useState<Table[]>([]);
  const [future, setFuture] = useState<Table[]>([]);
  const current = { inputs, outputs, columns };
  return {
    commit(patch: Partial<Table>) {
      if (
        (patch.inputs ?? inputs) !== inputs ||
        (patch.outputs ?? outputs) !== outputs ||
        (patch.columns ?? columns) !== columns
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
}
