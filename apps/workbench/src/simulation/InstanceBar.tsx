import { instanceLevels } from "../editor/circuitPath";
import {
  navigatePage,
  type CircuitPage,
  type Side,
} from "../editor/circuitPages";
import { ArrowUp, ChevronDown, CornerUpLeft } from "lucide-react";
import { Button } from "../design/ui";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "../shared/Menu";
import { tip } from "../shared/Tooltips";
import { ofView } from "./store";
import { useEditor, useSimulationState, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** An ancestor belongs to the tab whose menu opened, even on the background
 * side of a split. Reuse its tab if open, otherwise replace the view on that side. */
export function InstancePath({
  page,
  side,
  label,
}: {
  page: CircuitPage;
  side: Side;
  label: string;
}) {
  const { actions } = useWorkbench();
  const view = useView();
  const pages = useEditor((state) => state.pages);
  if (!view.doc || !page.ancestors.length) return null;
  const levels = instanceLevels(view.doc, page);
  const current = levels.at(-1)!;
  const leave = (level: number) => {
    const path = {
      circuitName: page.ancestors[level].circuit,
      ancestors: page.ancestors.slice(0, level),
    };
    actions.navigation.showPages(
      view,
      navigatePage({ ...pages, focus: side }, path),
    );
  };
  return (
    <Menu
      className="circuit-path-menu"
      label={`${label} 的路径`}
      trigger={<ChevronDown aria-hidden />}
      align="start"
      title={`查看路径与上层电路\n${current.detail}`}
    >
      <MenuLabel>{levels.map((level) => level.text).join(" › ")}</MenuLabel>
      {page.ancestors.map((_, offset) => {
        const index = page.ancestors.length - 1 - offset;
        const level = levels[index];
        return (
          <MenuItem
            key={index}
            icon={<ArrowUp />}
            title={level.detail}
            shortcut={offset === 0 && pages.focus === side ? "Alt+↑" : null}
            onSelect={() => leave(index)}
          >
            {`返回 ${level.text}`}
          </MenuItem>
        );
      })}
      <MenuSeparator />
      <MenuLabel>修改「{page.circuitName}」会影响它的所有实例</MenuLabel>
    </Menu>
  );
}

/** A different view can keep running while the canvas shows a static page. */
export function InstanceStatus() {
  const { actions } = useWorkbench();
  const view = useView();
  const state = useSimulationState();
  const { run } = state;
  if (!view.doc || !run || ofView(state, view)) return null;
  const origin = `${run.documentName} · ${run.rootCircuit}`;
  return (
    <Button
      variant="ghost"
      color="gray"
      className="return-simulation"
      aria-label={`返回仿真 ${origin}`}
      {...tip(`返回仿真 ${origin}`)}
      onClick={() => actions.navigation.returnToSimulation(view)}
    >
      <CornerUpLeft aria-hidden />
      <span>
        返回仿真 {view.doc.id === run.documentId ? run.rootCircuit : origin}
      </span>
    </Button>
  );
}
