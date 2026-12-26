import type { Document, Point } from "../shared/types";
import { instanceLevels, resolvePath } from "../editor/circuitPath";

export interface Location {
  id: string;
  documentId: string;
  revision: string;
  root: string;
  circuit: string;
  path: string[];
  component: string;
  point: Point | null;
  message: string | null;
  cases?: unknown;
}

/** A stale path must not fall back to a similarly named component in an ancestor. */
export function resolveLocation(doc: Document, target: Location) {
  if (doc.id !== target.documentId || doc.revision !== target.revision) return;
  const path = resolvePath(doc, target.root, target.path);
  if (
    path.ancestors.length !== target.path.length ||
    path.circuitName !== target.circuit ||
    (path.ancestors[0]?.circuit ?? path.circuitName) !== target.root
  )
    return;
  const part = doc.circuits
    .find((c) => c.name === path.circuitName)
    ?.components.find((c) => c.id === target.component);
  if (!part) return;
  const at = target.point ?? part.location;
  const levels = instanceLevels(doc, path).map((level) => level.text);
  const label = part.attributes.label?.trim() || part.name;
  return {
    ...target,
    path,
    title: [...levels, label].join(" › ") + `  (${at.x}, ${at.y})`,
  };
}

/** Find the nearest reused definition, including a shared parent of a single placement. */
export function sharedUse(doc: Pick<Document, "circuits">, target: string) {
  const parents = new Map<string, string[]>();
  for (const c of doc.circuits) {
    for (const part of c.components) {
      if (part.library != null) continue;
      const callers = parents.get(part.name) ?? [];
      callers.push(c.name);
      parents.set(part.name, callers);
    }
  }
  const seen = new Set<string>();
  let child = target;
  while (!seen.has(child)) {
    seen.add(child);
    const placements = parents.get(child);
    if (!placements) return;
    if (placements.length > 1) {
      const sheets = new Set(placements);
      return {
        child,
        parent: sheets.size === 1 ? placements[0] : undefined,
        sheets: sheets.size,
        count: placements.length,
      };
    }
    child = placements[0];
  }
}
