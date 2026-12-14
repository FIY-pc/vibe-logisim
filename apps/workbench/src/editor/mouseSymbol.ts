import {
  mouseBounds,
  mousePorts,
  mousePitch,
  type MouseGroup,
  type mouseIndex,
} from "../peripherals/mouse";
import type { Component } from "../shared/types";
import type { ConnectionFocus } from "./connectivity";
import type { Op, SymbolEntry, SymbolPicture } from "./symbols";

// Draw one body in the same scene as the wires. Leave each terminal at its
// native location for routing and simulation, including during move previews.
function body(label = ""): Op[] {
  const ops: Op[] = [
    ["C", "#ffffff"],
    ["q", -110, -15, 100, 120, 10, 10],
    ["C", "#111111"],
    ["W", 2, 1, 1],
    ["Q", -110, -15, 100, 120, 10, 10],
    ["Q", -102, 25, 24, 36, 24, 24],
    ["L", -102, 41, -78, 41],
    ["L", -90, 25, -90, 41],
    ["C", "#ffffff"],
    ["q", -93, 30, 6, 9, 5, 5],
    ["C", "#111111"],
    ["Q", -92, 30, 4, 9, 4, 4],
  ];
  for (const [i, { label: name, width }] of mousePorts.entries()) {
    const y = i * mousePitch;
    ops.push(
      ["C", "#111111"],
      ["W", width > 1 ? 3 : 1.5, 1, 1],
      ["L", -10, y, 0, y],
      ["o", -2.5, y - 2.5, 5, 5],
      ["F", "SansSerif", 0, 12],
      ["T", name, i < 2 ? -52 : -68, y + 4],
      ["C", "#555a65"],
      ["F", "SansSerif", 0, 10],
      ["T", width + "位", -34, y + 4],
    );
  }
  if (label)
    ops.push(
      ["C", "#111111"],
      ["F", "SansSerif", 0, 12],
      ["T", label, -109, -20],
    );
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
export function mouseSymbol(group: MouseGroup, part: Component): SymbolEntry {
  const bounds = {
    ...mouseBounds,
    y: mouseBounds.y + group.x.location.y - part.location.y,
  };
  const label = group.data.label;
  const anchor = group.x.id === part.id;
  const width = Number(part.attributes.width ?? "1");
  return {
    picture: {
      fixed: true,
      bounds,
      ink:
        anchor && label
          ? {
              ...bounds,
              y: bounds.y - 20,
              height: bounds.height + 20,
              width: Math.max(bounds.width, 12 * label.length),
            }
          : bounds,
      ports: [{ x: 0, y: 0, index: 0, width, direction: "output" }],
      ops: anchor ? (label ? body(label) : mouseGhost.ops) : empty,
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
