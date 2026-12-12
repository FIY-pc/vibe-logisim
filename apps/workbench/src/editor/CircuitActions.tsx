import { Workflow } from "lucide-react";
import { Button } from "../design/ui";
import { useSettings, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { tip } from "../shared/Tooltips";

/** The shown circuit's interface editor and component search. */
export function CircuitActions() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const shortcuts = useSettings((state) => state.labels);
  if (!doc || !circuit) return null;
  const { setInterfaceTarget, setFind } = stores.editor.getState();
  return (
    <div className="circuit-actions">
      <Button
        variant="ghost"
        onClick={() => actions.editor.openLogic(view)}
        {...tip("用表达式或真值表生成、核对组合逻辑", shortcuts.logic)}
      >
        <Workflow aria-hidden />
        生成与核对…
      </Button>
      <Button
        variant="ghost"
        color="gray"
        onClick={() => setInterfaceTarget({ doc, circuit: circuit.name })}
      >
        封装与接口…
      </Button>
      <Button
        variant="ghost"
        color="gray"
        onClick={() => setFind("component")}
        {...tip("查找元件", shortcuts.find)}
      >
        查找元件…
      </Button>
    </div>
  );
}
