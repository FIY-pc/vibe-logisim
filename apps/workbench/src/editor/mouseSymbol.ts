import {
  mouseBounds,
  mousePorts,
  mousePitch,
  type MouseGroup,
  type mouseIndex,
} from "../peripherals/mouse";
import type { Bounds, Component } from "../shared/types";
import type { ConnectionFocus } from "./connectivity";
import type { Op, SymbolEntry, SymbolPicture } from "./symbols";

// Draw one body in the same scene as the wires. Leave each terminal at its
// native location for routing and simulation, including during move previews.
function body(group?: MouseGroup): Op[] {
  const ink = "#21354b";
  const ops: Op[] = [
    ["C", "#f3f6fa"],
    ["q", -110, -15, 100, 120, 10, 10],
    ["C", ink],
    ["W", 1.5, 1, 1],
    ["Q", -110, -15, 100, 120, 10, 10],
    ["Q", -99, 34, 16, 22, 16, 16],
    ["L", -91, 39, -91, 43],
  ];
  for (const [i, port] of mousePorts.entries()) {
    const y = i * mousePitch;
    const width = group
      ? Number(group[port.role].attributes.width ?? 1)
      : port.width;
    ops.push(
      ["W", width > 1 ? 3 : 1.5, 1, 1],
      ["L", -10, y, 0, y],
      ["o", -2.5, y - 2.5, 5, 5],
      ["F", "SansSerif", 0, 14],
      ["T", port.label, i < 2 ? -32 : -50, y + 5],
    );
  }
  const label = group?.data.label;
  if (label) ops.push(["F", "SansSerif", 0, 12], ["T", label, -109, -20]);
  return ops;
}

export const mouseGhost: SymbolPicture = {
  bounds: mouseBounds,
  ink: mouseBounds,
  ports: mousePorts.map(({ width }, index) => ({
    index,
    width,
    direction: "output",
    x: 0,
    y: index * mousePitch,
  })),
  ops: body(),
};
const empty: Op[] = [];
export function mouseSymbol(
  group: MouseGroup,
  part: Component,
  pad?: Bounds,
): SymbolEntry {
  const bounds = {
    ...mouseBounds,
    y: mouseBounds.y + group.x.location.y - part.location.y,
  };
  const label = group.data.label;
  const anchor = group.x.id === part.id;
  const width = Number(part.attributes.width ?? "1");
  // Fit the independent pad along with its connector. Keep the physical
  // bounds for wiring, box selection and navigating to a terminal.
  let ink = bounds;
  if (anchor && label)
    ink = {
      ...ink,
      y: ink.y - 20,
      height: ink.height + 20,
      width: Math.max(ink.width, 12 * label.length),
    };
  if (anchor && pad) {
    const left = pad.x - part.location.x;
    const top = pad.y - part.location.y;
    const x = Math.min(left, ink.x);
    const y = Math.min(top, ink.y);
    ink = {
      x,
      y,
      width: Math.max(ink.x + ink.width, left + pad.width) - x,
      height: Math.max(ink.y + ink.height, top + pad.height) - y,
    };
  }
  return {
    picture: {
      fixed: true,
      bounds,
      ink,
      ports: [{ x: 0, y: 0, index: 0, width, direction: "output" }],
      ops: anchor ? body(group) : empty,
    },
    definition: null,
    error: "",
  };
}

// Keep the original net ids and signal origins; translate the four native
// input pins to their public output names for the connection and trace views.
export function mouseConnections(
  focus: ConnectionFocus | null,
  mice: ReturnType<typeof mouseIndex>,
) {
  if (!focus || !mice.groups.length) return focus;
  return {
    ...focus,
    components: focus.components.map((c) => {
      const group = mice.byId.get(c.componentId);
      if (!group) return c;
      const port = mousePorts.find(
        ({ role }) => group[role].id === c.componentId,
      )!;
      return {
        ...c,
        groupId: group.x.id,
        selector: { ...c.selector, label: group.data.label || "鼠标输入" },
        ends: c.ends.map((end) => ({
          ...end,
          semanticRole: null,
          runtimeTooltip: port.label,
        })),
      };
    }),
  };
}
