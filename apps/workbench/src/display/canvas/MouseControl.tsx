import { useLayoutEffect, useMemo, useRef, type CSSProperties } from "react";
import { useWorkbench } from "../../app/provider";
import { useSimulation, useView } from "../../app/hooks";
import { mouseReading, panelRoot } from "../../simulation/store";
import { mouseGroups, type MouseGroup } from "../../peripherals/mouse";
import { mouseArea } from "../../peripherals/mouseArea";
import { mousePortsFor, trackPointer } from "../../peripherals/pointer";
import type { View as Camera } from "../../editor/geometry";
import type { View } from "../../app/view";

type Surface = { camera: Camera } | { display: string; size: [number, number] };

// In a circuit the poke tool owns the pad. In an enlarged view, only pads
// explicitly attached to this display are projected into its logical pixels.
export function MouseSurface(surface: Surface) {
  const view = useView();
  const { doc, circuit } = view;
  const root = useSimulation((s) => panelRoot(s, view));
  const areas = useMemo(
    () =>
      doc && circuit
        ? mouseGroups(doc, circuit.components)
            .filter(
              (group) =>
                group.data.version === 2 ||
                (!view.instance.length && circuit.name === root),
            )
            .map((group) => ({
              group,
              ...mouseArea(group, circuit.components),
            }))
        : [],
    [doc, circuit, view.instance.length, root],
  );
  const { stores, actions } = useWorkbench();
  const interactive = "camera" in surface && areas.length > 0;
  useLayoutEffect(() => {
    if (!interactive) return;
    const escape = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        event.target === stores.editor.getState().canvas.current
      ) {
        event.preventDefault();
        actions.editor.chooseTool("select");
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [interactive, actions, stores]);
  return areas.map(({ group, bounds, screen, region }) => {
    let style: CSSProperties;
    if ("camera" in surface) {
      const { x, y, scale } = surface.camera;
      style = {
        left: (bounds.x - x) * scale,
        top: (bounds.y - y) * scale,
        width: bounds.width * scale,
        height: bounds.height * scale,
      };
    } else {
      if (!region || screen?.id !== surface.display) return null;
      const [w, h] = surface.size;
      style = {
        left: (100 * region.x) / w + "%",
        top: (100 * region.y) / h + "%",
        width: (100 * region.width) / w + "%",
        height: (100 * region.height) / h + "%",
      };
    }
    return (
      <Pad
        key={group.x.id}
        view={view}
        group={group}
        standalone={!screen}
        style={style}
      />
    );
  });
}

function Pad({
  view,
  group,
  standalone,
  style,
}: {
  view: View;
  group: MouseGroup;
  standalone: boolean;
  style: CSSProperties;
}) {
  const { stores, actions } = useWorkbench();
  const ref = useRef<HTMLDivElement>(null);
  const valid = useSimulation(
    (s) => standalone && mouseReading(s, view, group.valid) === "1",
  );
  useLayoutEffect(() => {
    const el = ref.current!;
    const owner = el.closest<HTMLElement>(".canvas,.display-page")!;
    const ports = mousePortsFor(group);
    const write = actions.simulation.canvasPointer(view, group.x.id, ports);
    const { cancel, dispose } = trackPointer(el, {
      ports,
      write,
      focusKeys: () => owner.focus({ preventScroll: true }),
    });
    const leave = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node && owner.contains(e.relatedTarget)))
        cancel();
    };
    owner.addEventListener("focusout", leave);
    // Starting a run for the first press must preserve capture. Replacing
    // or stopping that run, or disabling propagation, ends the gesture.
    const stop = stores.simulation.subscribe((next, previous) => {
      if (
        (previous.run && previous.run.runId !== next.run?.runId) ||
        (previous.frame?.clock.automatic && !next.frame?.clock.automatic)
      )
        cancel();
    });
    return () => {
      stop();
      owner.removeEventListener("focusout", leave);
      dispose();
    };
  }, [actions, stores, view, group]);
  return (
    <div
      ref={ref}
      className="canvas-pointer"
      role="application"
      aria-label="鼠标操作区"
      data-mouse-id={group.x.id}
      data-pad={standalone ? "" : undefined}
      data-valid={valid ? "" : undefined}
      style={style}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerMove={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    />
  );
}
