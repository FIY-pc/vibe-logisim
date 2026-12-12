import { Button } from "../design/ui";
import { House, Plus } from "lucide-react";
import { Menu, MenuItem, MenuSeparator } from "../shared/Menu";
import type { Document } from "../shared/types";
import { useEditor, useNotices, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { fullText } from "../shared/Tooltips";

/** The circuits of the active document, with the shown circuit's commands. */
export function CircuitList({ doc: d }: { doc: Document }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { circuit } = view;
  const circuitSearch = useEditor((state) => state.circuitSearch);
  const onError = useNotices((state) => state.onError);
  const { setRenameCircuit, setInterfaceTarget, setCircuitPrompt } =
    stores.editor.getState();
  const { editor: editing, navigation } = actions;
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
            {c.name === circuit?.name && (
              <Menu label="电路操作">
                <MenuItem onSelect={() => editing.openLogic(view)}>
                  生成与核对组合逻辑…
                </MenuItem>
                <MenuItem onSelect={() => setRenameCircuit(true)}>
                  重命名…
                </MenuItem>
                <MenuItem
                  onSelect={() =>
                    setInterfaceTarget({ doc: d, circuit: c.name })
                  }
                >
                  封装与接口…
                </MenuItem>
                <MenuItem
                  disabled={d.main === c.name}
                  onSelect={() =>
                    void editing.edit(view, { kind: "setMain" }).catch(onError)
                  }
                >
                  设为主电路
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  danger
                  disabled={d.circuits.length === 1}
                  onSelect={() => navigation.requestDeleteCircuit(view)}
                >
                  删除电路…
                </MenuItem>
              </Menu>
            )}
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
