import { Fragment, useMemo } from "react";
import { ArrowUp, ChevronRight, CornerUpLeft } from "lucide-react";
import { Button, IconButton } from "../design/ui";
import { Menu, MenuItem } from "../shared/Menu";
import { fullText, tip } from "../shared/Tooltips";
import { ofView } from "./store";
import { useSimulationState, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Different instances of the same circuit can have different values.
 * Disambiguate them by label, or by their position if there is no unique label. */
export function InstancePath() {
  const { actions } = useWorkbench();
  const view = useView();
  const { doc, circuit, ancestors } = view;
  const levels = useMemo(() => {
    if (!doc || !circuit) return [];
    return [...ancestors.map((a) => a.circuit), circuit.name].map((name, i) => {
      const via = ancestors[i - 1];
      if (!via) return { text: name, detail: name };
      const siblings =
        doc.circuits
          .find((c) => c.name === via.circuit)
          ?.components.filter((c) => !c.library && c.name === name) ?? [];
      const part = siblings.find((c) => c.id === via.id);
      if (!part) return { text: name, detail: name };
      const label = part.attributes.label?.trim();
      const at = `(${part.location.x}, ${part.location.y})`;
      const unique =
        label &&
        !siblings.some(
          (c) => c !== part && c.attributes.label?.trim() === label,
        );
      const text =
        unique && label !== name
          ? `${name} · ${label}`
          : siblings.length > 1
            ? `${name} ${at}`
            : name;
      return { text, detail: `${text} · 位于 ${via.circuit} ${at}` };
    });
  }, [doc, circuit, ancestors]);
  if (!doc || !circuit) return null;
  const current = levels.at(-1)!;
  const parent = levels.at(-2);
  const leave = (level: number) =>
    actions.navigation.leaveInstance(view, level);
  const compact = levels.length > 4;
  return (
    <nav className="circuit-path" aria-label="电路路径">
      {parent && (
        <IconButton
          aria-label="返回上层电路"
          {...tip(`返回 ${parent.text}`, "Alt+↑")}
          onClick={() => actions.navigation.leaveInstance(view)}
        >
          <ArrowUp aria-hidden />
        </IconButton>
      )}
      {ancestors.map((step, i) => {
        const level = levels[i];
        if (compact && i > 0 && i < ancestors.length - 1)
          return i === 1 ? (
            <Fragment key="hidden">
              <Menu label="其余上层电路" align="start">
                {levels.slice(1, -2).map((hidden, j) => (
                  <MenuItem
                    key={j}
                    title={hidden.detail}
                    onSelect={() => leave(j + 1)}
                  >
                    {hidden.text}
                  </MenuItem>
                ))}
              </Menu>
              <ChevronRight size={13} aria-hidden />
            </Fragment>
          ) : null;
        return (
          <Fragment key={step.circuit}>
            <Button
              variant="ghost"
              color="gray"
              aria-label={`返回 ${level.text}`}
              {...tip(level.detail)}
              onClick={() => leave(i)}
            >
              <span>{level.text}</span>
            </Button>
            <ChevronRight size={13} aria-hidden />
          </Fragment>
        );
      })}
      <strong
        aria-current="page"
        {...(parent ? tip(current.detail) : fullText(current.text))}
      >
        {current.text}
      </strong>
      {parent && (
        <span
          className="shared-definition"
          {...tip(`修改「${circuit.name}」会影响所有使用它的实例。
从电路列表打开可单独仿真。`)}
        >
          共享<span>定义</span>
        </span>
      )}
    </nav>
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
