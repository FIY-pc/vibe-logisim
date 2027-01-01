import type { Bounds, Component, Document, Edit, Point } from "../shared/types";

export interface MouseData {
  version: 1 | 2;
  role: "x";
  label?: string;
  target?: string;
  // Directed endpoints. "max" is the value at the right/bottom edge.
  minX?: number;
  minY?: number;
  pad?: Bounds;
  attachment?: Bounds & { screenId: string };
  maxX?: number;
  maxY?: number;
}
export const mousePorts = [
  { role: "x", label: "X", width: 8 },
  { role: "y", label: "Y", width: 8 },
  { role: "buttons", label: "按键", width: 5 },
  { role: "valid", label: "有效", width: 1 },
] as const;
type Role = (typeof mousePorts)[number]["role"];
export type MouseGroup = Record<Role, Component> & { data: MouseData };
export const mouseBounds = { x: -110, y: -15, width: 110, height: 120 };
export const mousePitch = 30;

export interface MouseAxis {
  start: number;
  end: number;
  width: number;
}

function portWidth(port: Component) {
  return Number(port.attributes.width ?? 1);
}

export function mouseAxes({ data, x, y }: MouseGroup): [MouseAxis, MouseAxis] {
  return [
    { start: data.minX ?? 0, end: data.maxX ?? 255, width: portWidth(x) },
    { start: data.minY ?? 0, end: data.maxY ?? 255, width: portWidth(y) },
  ];
}

/** Both endpoints participate. A negative endpoint selects two's complement. */
export function axisBits(a: number, b: number) {
  const lo = Math.min(a, b),
    hi = Math.max(a, b);
  for (let width = 1; width <= 32; width++) {
    const limit = 2 ** (width - 1);
    if (lo < 0 ? lo >= -limit && hi < limit : hi < 2 * limit) return width;
  }
  return Infinity;
}

export function mouseEdit(
  group: MouseGroup,
  data: MouseData,
  widths?: [number, number],
): Edit {
  const values: Record<string, string> = { vibeMouse: JSON.stringify(data) };
  if (widths && widths[0] !== portWidth(group.x))
    values.width = String(widths[0]);
  const x: Edit = { kind: "attributes", id: group.x.id, values };
  if (!widths || widths[1] === portWidth(group.y)) return x;
  return {
    kind: "batch",
    edits: [
      x,
      {
        kind: "attributes",
        id: group.y.id,
        values: {
          vibeMouse: group.y.attributes.vibeMouse,
          width: String(widths[1]),
        },
      },
    ],
  };
}

/** New mice are internal sources. Copying legacy pins never changes the
 * original sheet's interface. */
export function mouseSource(
  role: Role,
  width: number,
  data: Partial<MouseData>,
) {
  return {
    name: "Constant",
    attributes: {
      facing: "east",
      value: "0x0",
      width: String(width),
      vibeMouse: JSON.stringify({
        ...(role === "x" ? data : {}),
        version: 2,
        role,
      }),
    },
  };
}

export function mousePlacement(
  library: string,
  point: Point,
  pad?: Bounds,
): Edit {
  return {
    kind: "batch",
    edits: mousePorts.map(({ role, width }, i) => ({
      kind: "place",
      library,
      ...mouseSource(role, width, { pad }),
      location: { x: point.x, y: point.y + i * mousePitch },
    })),
  };
}

function validBox(area: Bounds, attached: boolean) {
  if (
    !area ||
    typeof area !== "object" ||
    Object.keys(area).length !== (attached ? 5 : 4)
  )
    return false;
  const { x, y, width, height } = area;
  return (
    [x, y, width, height].every(
      (n) => Number.isInteger(n) && n >= -2147483648 && n <= 2147483647,
    ) &&
    width > 0 &&
    height > 0 &&
    x + width <= 2147483647 &&
    y + height <= 2147483647 &&
    (!attached ||
      (x >= 0 && y >= 0 && x + width <= 65535 && y + height <= 65535))
  );
}

const utf8 = new TextEncoder();
function readPort(c: Component, { role, width }: (typeof mousePorts)[number]) {
  const a = c.attributes;
  if (
    !a?.vibeMouse ||
    a.vibeMouse.length > 1024 ||
    utf8.encode(a.vibeMouse).length > 1024 ||
    (c.name === "Pin"
      ? (a.output ?? "false") !== "false" || a.tristate !== "false"
      : c.name !== "Constant" ||
        "output" in a ||
        "tristate" in a ||
        !/^(?:0x)?0+$/.test(a.value)) ||
    (a.facing ?? "east") !== "east" ||
    (role === "x" || role === "y"
      ? !/^(?:[1-9]|[12][0-9]|3[0-2])$/.test(a.width ?? "1")
      : (a.width ?? "1") !== String(width))
  )
    return;
  try {
    const m = JSON.parse(a.vibeMouse);
    if (m.version !== (c.name === "Pin" ? 1 : 2) || m.role !== role) return;
    if (role !== "x") return Object.keys(m).length === 2 ? m : undefined;
    if (
      Object.keys(m).some(
        (key) =>
          ![
            "version",
            "role",
            "label",
            "target",
            "minX",
            "minY",
            "maxX",
            "maxY",
            "pad",
            "attachment",
          ].includes(key),
      ) ||
      (m.label !== undefined &&
        (typeof m.label !== "string" ||
          [...m.label].length > 80 ||
          /\p{Cc}/u.test(m.label))) ||
      (m.target !== undefined &&
        (typeof m.target !== "string" ||
          !/^[A-Za-z0-9-]{1,64}$/.test(m.target))) ||
      (m.pad !== undefined && !validBox(m.pad, false)) ||
      (m.attachment !== undefined &&
        (!validBox(m.attachment, true) ||
          typeof m.attachment.screenId !== "string" ||
          !/^[A-Za-z0-9-]{1,64}$/.test(m.attachment.screenId))) ||
      [m.minX, m.maxX, m.minY, m.maxY].some(
        (n) => n !== undefined && !Number.isSafeInteger(n),
      )
    )
      return;
    return m as MouseData;
  } catch {
    return;
  }
}

/** All four terminals must agree. A partial, ambiguous or externally modified
 * bank stays visible as ordinary components and is never driven as a mouse. */
export function mouseGroups(doc: Document, parts: Component[]): MouseGroup[] {
  if (!parts.some((c) => c.attributes?.vibeMouse)) return [];
  const at = new Map<string, Component | null>();
  for (const c of parts) {
    if (c.name !== "Pin" && c.name !== "Constant") continue;
    const key = c.location.x + "," + c.location.y;
    at.set(key, at.has(key) ? null : c);
  }
  const groups: MouseGroup[] = [];
  for (const x of at.values()) {
    if (!x?.attributes?.vibeMouse) continue;
    const data = readPort(x, mousePorts[0]);
    if (
      !data ||
      !doc.libraries.some(
        (lib) => lib.id === x.library && lib.descriptor === "#Wiring",
      )
    )
      continue;
    const terminals = mousePorts.slice(1).map((port, i) => {
      const p = at.get(
        x.location.x + "," + (x.location.y + (i + 1) * mousePitch),
      );
      if (
        p &&
        p.name === x.name &&
        p.library === x.library &&
        readPort(p, port)
      )
        return p;
    });
    const [y, buttons, valid] = terminals;
    if (y && buttons && valid) {
      const group = { x, y, buttons, valid, data };
      if (
        mouseAxes(group).every(
          ({ start, end, width }) => axisBits(start, end) <= width,
        )
      )
        groups.push(group);
    }
  }
  return groups;
}

/** Selection and the inspector address one part. Native edits and previews
 * still need each of the underlying terminals, including for wire rerouting. */
export function mouseIndex(doc: Document, parts: Component[]) {
  const groups = mouseGroups(doc, parts);
  const byId = new Map<string, MouseGroup>();
  for (const group of groups)
    for (const { role } of mousePorts) byId.set(group[role].id, group);
  return {
    groups,
    byId,
    compact: (ids: string[]) =>
      byId.size ? [...new Set(ids.map((id) => byId.get(id)?.x.id ?? id))] : ids,
    expand: (ids: string[]) =>
      byId.size
        ? [
            ...new Set(
              ids.flatMap((id) => {
                const g = byId.get(id);
                return g ? mousePorts.map(({ role }) => g[role].id) : [id];
              }),
            ),
          ]
        : ids,
  };
}
