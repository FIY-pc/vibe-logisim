import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MousePointer2 } from "lucide-react";
import { useWorkbench } from "../../app/provider";
import { useEditor, useSimulation, useView } from "../../app/hooks";
import { currentView } from "../../app/view";
import { live, panelRoot } from "../../simulation/store";
import {
  mouseBounds,
  mousePorts,
  type MouseGroup,
} from "../../peripherals/mouse";
import { trackPointer } from "../../peripherals/pointer";
import { Button } from "../../design/ui";
import type { Bounds } from "../../shared/types";
import type { View as Camera } from "../../editor/geometry";

export interface PointerTarget {
  group: MouseGroup;
  area: Bounds | "zoom";
  runId: string;
  generation: number;
}

// Control is granted for one gesture surface in this run, never by the
// drawing file. All coordinates and button edges go to the chosen input bank.
export function MouseControl({
  group,
  area,
  label = "启用鼠标",
}: {
  group: MouseGroup;
  area?: PointerTarget["area"];
  label?: string;
}) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const root = useSimulation((s) => panelRoot(s, view));
  const mouse = useEditor((s) => s.pointer);
  const enabled = mouse?.group.x === group.x;
  const bits = useSimulation((s) =>
    enabled ? s.peripheral?.pins[group.buttons.id]?.bits : undefined,
  );
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  if (!doc || !circuit || view.instance.length || circuit.name !== root)
    return null;
  const start = async () => {
    const { simulation: sim } = actions;
    const valid = () =>
      mounted.current &&
      currentView(stores).scope === view.scope &&
      !currentView(stores).instance.length;
    setBusy(true);
    try {
      if (!(await sim.run(view, "start")) || !valid()) return;
      const state = stores.simulation.getState();
      const owner = live(state, view)?.run;
      const peripheral = state.peripheral;
      if (
        !owner ||
        owner.rootCircuit !== root ||
        !peripheral ||
        !state.frame?.clock.automatic
      )
        throw new Error("请在主电路中开启自动传播，再启用鼠标。");
      const ids = mousePorts.map(({ role }) => group[role].id);
      if (!ids.every((id) => peripheral.pins[id]?.input)) {
        const pins = [...new Set([...Object.keys(peripheral.pins), ...ids])];
        if (pins.length > 32)
          throw new Error("已接入的外设过多，请先释放其他输入。");
        const accepted = await sim.panelCommand(owner, {
          kind: "peripheral",
          generation: peripheral.generation,
          display: peripheral.display,
          commit: peripheral.commit,
          pins,
        });
        if (accepted === null)
          throw new Error("鼠标输入未接通，请检查仿真状态。");
      }
      const next = stores.simulation.getState();
      const bound = next.peripheral;
      if (
        !valid() ||
        next.run?.runId !== owner.runId ||
        !bound ||
        !ids.every((id) => bound.pins[id]?.input)
      )
        return;
      if (area !== "zoom") actions.editor.chooseTool("poke");
      stores.editor.getState().setPointer({
        group,
        area: area ?? {
          ...mouseBounds,
          x: group.x.location.x + mouseBounds.x,
          y: group.x.location.y + mouseBounds.y,
          width: 100,
        },
        runId: owner.runId,
        generation: bound.generation,
      });
    } catch (error) {
      if (valid()) stores.notices.getState().onError(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="canvas-mouse-control">
      <Button
        variant="soft"
        onPointerDown={(e) => {
          if (enabled) e.preventDefault();
        }}
        disabled={busy}
        onClick={() =>
          enabled ? stores.editor.getState().setPointer(null) : void start()
        }
      >
        <MousePointer2 size={14} />
        {enabled ? "停用鼠标" : label}
      </Button>
      {enabled &&
        (area === "zoom" ? (
          <span className="muted">Esc 退出</span>
        ) : (
          <output aria-label="鼠标按键">{bits ?? "—"}</output>
        ))}
    </div>
  );
}

export function MouseSurface({ camera }: { camera?: Camera }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const pointer = useEditor((s) =>
    s.pointer && (s.pointer.area === "zoom") === !camera ? s.pointer : null,
  );
  const ref = useRef<HTMLDivElement>(null);
  const run = useSimulation((s) =>
    pointer &&
    s.run?.runId === pointer.runId &&
    s.peripheral?.generation === pointer.generation &&
    s.frame?.clock.automatic &&
    !view.instance.length &&
    live(s, view)
      ? s.run
      : null,
  );
  const stop = () => {
    const editor = stores.editor.getState();
    if (editor.pointer === pointer) editor.setPointer(null);
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!pointer) return;
    if (!el || !run) {
      stop();
      return;
    }
    const { group, generation } = pointer;
    const ports = {
      y: group.y.id,
      buttons: group.buttons.id,
      valid: group.valid.id,
      maxX: group.data.maxX ?? 255,
      maxY: group.data.maxY ?? 255,
    };
    const focus = () => el.focus({ preventScroll: true });
    focus();
    const cancel = trackPointer(
      el,
      (word) =>
        actions.simulation.panelCommand(run, {
          kind: "pointer",
          generation,
          id: group.x.id,
          ports,
          word,
        }),
      focus,
    );
    document.addEventListener("visibilitychange", stop);
    window.addEventListener("blur", stop);
    return () => {
      document.removeEventListener("visibilitychange", stop);
      window.removeEventListener("blur", stop);
      cancel();
      stop();
    };
  }, [pointer, run]);
  if (!pointer || !run) return null;
  const { area } = pointer;
  return (
    <div
      className="canvas-pointer"
      role="application"
      aria-label="鼠标操作区"
      tabIndex={-1}
      ref={ref}
      style={
        !camera || area === "zoom"
          ? { inset: 0 }
          : {
              left: (area.x - camera.x) * camera.scale,
              top: (area.y - camera.y) * camera.scale,
              width: area.width * camera.scale,
              height: area.height * camera.scale,
            }
      }
      onBlur={stop}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") {
          e.preventDefault();
          stop();
          if (camera) actions.editor.focusCanvas();
          else
            e.currentTarget
              .closest<HTMLElement>(".display-page")
              ?.focus({ preventScroll: true });
        }
      }}
    />
  );
}
