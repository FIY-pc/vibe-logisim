import { isDisplayCircuit } from "../display/device";
import { isComposing } from "../shared/shortcuts";
import { useEffect, useRef } from "react";
import { Button, IconButton } from "../design/ui";
import { House, Plus, Columns2 } from "lucide-react";
import { CircuitActions } from "./CircuitActions";
import type { Document } from "../shared/types";
import { useEditor, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { fullText, tip } from "../shared/Tooltips";
import { useCircuitDrag } from "./useCircuitDrag";

/** The circuits of the active document, with the shown circuit's commands. */
export function CircuitList({ doc: d }: { doc: Document }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { circuit } = view;
  const pages = useEditor((state) => state.pages);
  const { focus, left, right } = pages;
  const drag = useCircuitDrag(view, pages);
  const open = new Set(
    [...left.tabs, ...(right?.tabs ?? [])].map((t) => t.circuitName),
  );
  const hint = (name: string) => {
    if (open.has(name)) {
      if (!right && left.tabs.length === 1) return fullText(name);
      return tip(
        `${name}\n${right ? "拖到另一栏移动标签" : "拖到画布左右边缘并排显示"}`,
      );
    }
    return tip(
      `${name}\n${right ? "拖到目标画布另开标签" : "拖到画布中央另开标签，拖到左右边缘并排显示"}`,
    );
  };
  const direction = focus === "left" ? "右" : "左";
  const visit = (name: string, beside = false) => {
    navigation.browseCircuit(view, name, beside);
    requestAnimationFrame(() =>
      stores.editor.getState().canvas.current?.focus({ preventScroll: true }),
    );
  };
  const circuitSearch = useEditor((state) => state.circuitSearch);
  const { setCircuitPrompt, circuitSearchInput } = stores.editor.getState();
  const { navigation } = actions;
  const list = useRef<HTMLDivElement>(null);
  const query = circuitSearch.trim().toLowerCase();
  const matches = d.circuits.filter(
    (c) => !isDisplayCircuit(c) && c.name.toLowerCase().includes(query),
  );
  useEffect(() => {
    const active = list.current?.querySelector<HTMLElement>(
      '[aria-current="page"]',
    );
    if (!active || query) return;
    const reveal = () => active.scrollIntoView?.({ block: "nearest" });
    reveal();
    // The properties pane can appear under a short list or tabs may be
    // revealed from display:none. Do not scroll on ordinary pointer input.
    const viewport = active.closest(".document-list");
    if (!viewport) return;
    const resize = new ResizeObserver(reveal);
    resize.observe(viewport);
    return () => resize.disconnect();
  }, [d.id, circuit?.name, query]);
  return (
    <div
      className="circuit-list"
      ref={list}
      onKeyDown={(e) => {
        if (
          isComposing(e.nativeEvent) ||
          !(e.target instanceof HTMLButtonElement) ||
          !e.target.hasAttribute("data-circuit-name")
        )
          return;
        const rows = [
          ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
            "[data-circuit-name]",
          ),
        ];
        if (
          e.key === "Escape" ||
          e.key === "ArrowUp" ||
          e.key === "ArrowDown"
        ) {
          e.preventDefault();
          const next =
            e.key === "Escape"
              ? null
              : rows[rows.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)];
          (next ?? circuitSearchInput.current)?.focus();
        }
      }}
    >
      {!matches.length && (
        <p className="quiet-empty" role="status">
          找不到匹配的电路
        </p>
      )}
      {matches.map((c) => (
        <div className="circuit-row" key={c.name}>
          <Button
            variant="ghost"
            color="gray"
            className={c.name === circuit?.name ? "active" : ""}
            data-circuit-name={c.name}
            aria-current={c.name === circuit?.name ? "page" : undefined}
            {...hint(c.name)}
            {...drag(c.name, () => visit(c.name))}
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
          {c.name !== circuit?.name &&
            c.name !== left.shown.circuitName &&
            c.name !== right?.shown.circuitName && (
              <IconButton
                className="circuit-open-beside"
                data-tip={`在${direction}侧打开`}
                aria-label={`在${direction}侧打开 ${c.name}`}
                onClick={() => visit(c.name, true)}
              >
                <Columns2 size={14} />
              </IconButton>
            )}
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
        新建子电路
      </Button>
    </div>
  );
}
