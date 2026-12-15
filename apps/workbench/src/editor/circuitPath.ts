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

/** Address repeated instances by their unique label or position. */
export function instanceLevels(
  doc: Document,
  { circuitName, ancestors }: CircuitPath,
) {
  return [...ancestors.map((a) => a.circuit), circuitName].map((name, i) => {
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
      !siblings.some((c) => c !== part && c.attributes.label?.trim() === label);
    const text =
      unique && label !== name
        ? `${name} · ${label}`
        : siblings.length > 1
          ? `${name} ${at}`
          : name;
    return { text, detail: `${text} · 位于 ${via.circuit} ${at}` };
  });
}
