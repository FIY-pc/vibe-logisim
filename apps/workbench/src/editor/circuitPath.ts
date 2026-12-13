import type { Document, Circuit } from "../shared/types";

/** Each link records a circuit and the component followed inside it.
 * The child name is the next circuit in the path. A component id alone
 * is insufficient, since a replacement at the same point can reuse it. */
export interface CircuitPath {
  circuitName: string;
  ancestors: { circuit: string; id: string }[];
}

export const standalone = (circuitName: string): CircuitPath => ({
  circuitName,
  ancestors: [],
});

/** Resolve an instance from a live frame, or recheck an existing path
 * against an edited document. A broken link stops at its parent. */
export function resolvePath(
  doc: Document,
  root: string,
  ids: string[],
  expected?: CircuitPath,
): CircuitPath {
  const top = doc.circuits.find((c) => c.name === root);
  if (!top) return standalone(doc.main);
  let page: Circuit = top;
  const ancestors: CircuitPath["ancestors"] = [];
  for (const id of ids) {
    const child = page.components.find((c) => c.id === id && !c.library);
    if (!child) break;
    const name =
      expected?.ancestors[ancestors.length + 1]?.circuit ??
      expected?.circuitName;
    if (name !== undefined && child.name !== name) break;
    const next = doc.circuits.find((c) => c.name === child.name);
    if (
      !next ||
      next === page ||
      ancestors.some((step) => step.circuit === next.name)
    )
      break;
    ancestors.push({ circuit: page.name, id });
    page = next;
  }
  return { circuitName: page.name, ancestors };
}

export function restorePath(doc: Document, saved: CircuitPath): CircuitPath {
  const { ancestors, circuitName } = saved;
  const resolved = resolvePath(
    doc,
    ancestors[0]?.circuit ?? circuitName,
    ancestors.map((step) => step.id),
    saved,
  );
  return resolved.circuitName === circuitName &&
    resolved.ancestors.length === ancestors.length
    ? saved
    : resolved;
}
