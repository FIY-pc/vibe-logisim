import type { Component, Document, Edit, Point } from "../shared/types";

export interface MouseData {
  version: 1;
  role: "x";
  label?: string;
  target?: string;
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

export function mousePlacement(library: string, point: Point): Edit {
  return {
    kind: "batch",
    edits: mousePorts.map(({ role, width }, i) => ({
      kind: "place",
      library,
      name: "Pin",
      location: { x: point.x, y: point.y + i * mousePitch },
      attributes: {
        output: "false",
        facing: "east",
        width: String(width),
        tristate: "false",
        vibeMouse: JSON.stringify({ version: 1, role }),
      },
    })),
  };
}

function readPort(c: Component, { role, width }: (typeof mousePorts)[number]) {
  const a = c.attributes;
  if (
    !a.vibeMouse ||
    a.vibeMouse.length > 1024 ||
    (a.output ?? "false") !== "false" ||
    (a.facing ?? "east") !== "east" ||
    (a.width ?? "1") !== String(width) ||
    a.tristate !== "false"
  )
    return;
  try {
    const m = JSON.parse(a.vibeMouse);
    if (m.version !== 1 || m.role !== role) return;
    if (role !== "x") return Object.keys(m).length === 2 ? m : undefined;
    if (
      Object.keys(m).some(
        (key) =>
          !["version", "role", "label", "target", "maxX", "maxY"].includes(key),
      ) ||
      (m.label !== undefined &&
        (typeof m.label !== "string" ||
          [...m.label].length > 80 ||
          /\p{Cc}/u.test(m.label))) ||
      (m.target !== undefined &&
        (typeof m.target !== "string" ||
          !/^[A-Za-z0-9-]{1,64}$/.test(m.target))) ||
      [m.maxX, m.maxY].some(
        (n) => n !== undefined && (!Number.isInteger(n) || n < 1 || n > 255),
      )
    )
      return;
    return m as MouseData;
  } catch {
    return;
  }
}

/** All four terminals must agree. A partial, ambiguous or externally modified
 * bank stays visible as ordinary pins and is never driven as a mouse. */
export function mouseGroups(doc: Document, parts: Component[]): MouseGroup[] {
  if (!parts.some((c) => c.attributes.vibeMouse)) return [];
  const at = new Map<string, Component | null>();
  for (const c of parts) {
    if (c.name !== "Pin") continue;
    const key = c.location.x + "," + c.location.y;
    at.set(key, at.has(key) ? null : c);
  }
  const groups: MouseGroup[] = [];
  for (const x of at.values()) {
    if (!x?.attributes.vibeMouse) continue;
    const data = readPort(x, mousePorts[0]);
    if (
      !data ||
      !doc.libraries.some(
        (lib) => lib.id === x.library && lib.descriptor === "#Wiring",
      )
    )
      continue;
    const pins = mousePorts.slice(1).map((port, i) => {
      const p = at.get(
        x.location.x + "," + (x.location.y + (i + 1) * mousePitch),
      );
      if (p && p.library === x.library && readPort(p, port)) return p;
    });
    const [y, buttons, valid] = pins;
    if (y && buttons && valid) groups.push({ x, y, buttons, valid, data });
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
