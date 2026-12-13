import { Button } from "../design/ui";
import { House, Plus } from "lucide-react";
import { CircuitActions } from "./CircuitActions";
import type { Document } from "../shared/types";
import { useEditor, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { fullText } from "../shared/Tooltips";

/** The circuits of the active document, with the shown circuit's commands. */
export function CircuitList({ doc: d }: { doc: Document }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { circuit } = view;
  const circuitSearch = useEditor((state) => state.circuitSearch);
  const { setCircuitPrompt } = stores.editor.getState();
  const { navigation } = actions;
  return (
    <div className="circuit-list">
      {d.circuits
        .filter((c) =>
          c.name.toLowerCase().includes(circuitSearch.toLowerCase()),
        )
        .map((c) => (
          <div className="circuit-row" key={c.name}>
            <Button
              variant="ghost"
              color="gray"
              className={c.name === circuit?.name ? "active" : ""}
              onClick={() => navigation.switchCircuit(view, c.name)}
              {...fullText(c.name)}
            >
              <span>{c.name}</span>
              {d.main === c.name && (
                <span
                  className="main-marker"
                  role="img"
                  aria-label="主电路"
                  data-tip="主电路"
                >
                  <House size={12} aria-hidden="true" />
                </span>
              )}
            </Button>
            {c.name === circuit?.name && <CircuitActions compact />}
          </div>
        ))}
      <Button
        variant="ghost"
        color="gray"
        className="muted"
        onClick={() => setCircuitPrompt(true)}
      >
        <Plus size={13} />
        新建电路
      </Button>
    </div>
  );
}
