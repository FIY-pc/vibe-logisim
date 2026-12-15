import { panelRoot } from "../simulation/store";
import {
  useSimulation,
  useSelection,
  useView,
  useSettings,
  useShell,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { MenuItem, MenuSeparator } from "../shared/Menu";
import { selectedOutputs } from "./logicEntry";
import { isInstrument, uniqueParts } from "../peripherals/parts";
import { isDevice } from "../peripherals/binding";
import { libraryDescriptor } from "./componentLabels";

export function CanvasCommands({ insert }: { insert: () => void }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const ids = useSelection();
  const panel = useSimulation((state) => panelRoot(state, view));
  const shortcuts = useSettings((s) => s.labels);
  const busy = useShell((s) => !!s.pending);
  if (!doc || !circuit) return null;
  if (!ids.length)
    return (
      <>
        <MenuItem onSelect={insert}>在此添加元件…</MenuItem>
        <MenuItem
          shortcut={shortcuts.find}
          onSelect={() => stores.editor.getState().setFind("component")}
        >
          查找元件…
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          shortcut={shortcuts.fit}
          onSelect={() => stores.editor.getState().requestFit()}
        >
          适合窗口
        </MenuItem>
      </>
    );
  const part =
    ids.length === 1
      ? circuit.components.find((c) => c.id === ids[0])
      : undefined;
  const eligible = uniqueParts(circuit.components);
  const instruments =
    circuit.name !== panel || view.instance.length
      ? []
      : eligible.filter((p) => ids.includes(p.id) && isInstrument(doc, p));
  const labels = selectedOutputs(doc, circuit, ids);
  const names =
    labels.length > 2 ? `${labels.length} 个输出` : labels.join("、");
  return (
    <>
      {part &&
        !part.library &&
        doc.circuits.some((c) => c.name === part.name) && (
          <>
            <MenuItem
              onSelect={() =>
                actions.navigation.enterCircuit(view, part.name, part.id)
              }
            >
              进入 {part.name}
            </MenuItem>
            <MenuItem
              onSelect={() =>
                actions.navigation.enterCircuit(view, part.name, part.id, true)
              }
            >
              在{stores.editor.getState().pages.focus === "left" ? "右" : "左"}
              侧打开 {part.name}
            </MenuItem>
          </>
        )}
      {instruments.length > 0 && (
        <MenuItem
          disabled={busy}
          onSelect={() =>
            actions.simulation.openPanel(
              view,
              undefined,
              instruments.map((p) => p.id),
            )
          }
        >
          加入作品视图{instruments.length > 1 ? " · " + instruments.length : ""}
        </MenuItem>
      )}
      {part &&
        !view.instance.length &&
        circuit.name === panel &&
        eligible.includes(part) &&
        isDevice(doc, part) && (
          <MenuItem
            disabled={busy}
            onSelect={() => actions.simulation.openPanel(view, part.id)}
          >
            打开显示器
          </MenuItem>
        )}
      {part &&
        libraryDescriptor(doc, part.library) === "#Memory" &&
        ["ROM", "RAM"].includes(part.name) && (
          <MenuItem
            onSelect={() => actions.simulation.openMemory(view, part.id)}
          >
            查看存储器…
          </MenuItem>
        )}
      {labels.length > 0 && (
        <MenuItem
          shortcut={shortcuts.logic}
          onSelect={() => actions.editor.openLogic(view)}
        >
          生成或核对 {names}…
        </MenuItem>
      )}
      <MenuItem onSelect={() => stores.shell.getState().revealInspector()}>
        查看属性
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
      <MenuItem
        danger
        disabled={busy}
        shortcut="Delete"
        onSelect={() => stores.editor.getState().requestDelete(ids)}
      >
        删除所选
      </MenuItem>
    </>
  );
}
