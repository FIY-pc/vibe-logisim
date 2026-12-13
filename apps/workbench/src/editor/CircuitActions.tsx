import { ChevronDown, Workflow, ListChecks } from "lucide-react";
import { useNotices, useSettings, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Menu, MenuItem, MenuSeparator } from "../shared/Menu";

/** Both triggers act on the current page, never on a background document. */
export function CircuitActions({ compact = false }: { compact?: boolean }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const shortcuts = useSettings((state) => state.labels);
  const onError = useNotices((state) => state.onError);
  if (!doc || !circuit) return null;
  const { setCircuitPrompt, setRenameCircuit, setInterfaceTarget, setFind } =
    stores.editor.getState();
  return (
    <Menu
      label={compact ? "电路操作" : "电路"}
      align={compact ? "end" : "start"}
      trigger={
        compact ? undefined : (
          <>
            电路
            <ChevronDown aria-hidden />
          </>
        )
      }
    >
      {view.instance.length > 0 && (
        <>
          <MenuItem
            shortcut="Alt+↑"
            onSelect={() => actions.navigation.leaveInstance(view)}
          >
            返回上层电路
          </MenuItem>
          <MenuItem
            onSelect={() =>
              actions.navigation.switchCircuit(view, circuit.name)
            }
          >
            单独打开此电路
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      {!compact && (
        <>
          <MenuItem onSelect={() => setCircuitPrompt(true)}>
            新建子电路…
          </MenuItem>
          <MenuItem
            shortcut={shortcuts.circuitSearch}
            onSelect={() => setFind("circuit")}
          >
            查找电路…
          </MenuItem>
          <MenuItem
            shortcut={shortcuts.find}
            onSelect={() => setFind("component")}
          >
            查找元件…
          </MenuItem>
          <MenuItem
            onSelect={() => {
              const shell = stores.shell.getState();
              shell.setRight("connections");
              shell.setSide("review", true);
            }}
          >
            查看连接
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <MenuItem
        icon={<Workflow aria-hidden />}
        title={
          shortcuts.logic
            ? `按 ${shortcuts.logic} 根据所选输出生成或核对`
            : undefined
        }
        onSelect={() => actions.editor.openLogic(view, "generate")}
      >
        生成组合逻辑…
      </MenuItem>
      <MenuItem
        icon={<ListChecks aria-hidden />}
        title={
          shortcuts.logic
            ? `按 ${shortcuts.logic} 根据所选输出生成或核对`
            : undefined
        }
        onSelect={() => actions.editor.openLogic(view, "compare")}
      >
        核对已有逻辑…
      </MenuItem>
      <MenuItem
        onSelect={() => setInterfaceTarget({ doc, circuit: circuit.name })}
      >
        封装与接口…
      </MenuItem>
      <MenuSeparator />
      <MenuItem onSelect={() => setRenameCircuit(true)}>重命名…</MenuItem>
      <MenuItem
        disabled={doc.main === circuit.name}
        onSelect={() =>
          void actions.editor.edit(view, { kind: "setMain" }).catch(onError)
        }
      >
        设为主电路
      </MenuItem>
      <MenuItem
        danger
        disabled={doc.circuits.length === 1}
        onSelect={() => actions.navigation.requestDeleteCircuit(view)}
      >
        删除电路…
      </MenuItem>
    </Menu>
  );
}
