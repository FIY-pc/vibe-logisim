import type { Circuit, Document } from "../shared/types";
import type { CircuitPath } from "../editor/circuitPath";
import type { Stores } from "./createWorkbench";

/** The open path is independent of simulation.
 * `scope` identifies the circuit with the document
 * revision: selections and canvas observations apply only within the scope
 * they were made in. */
export interface View {
  doc: Document | null;
  circuit: Circuit | undefined;
  ancestors: CircuitPath["ancestors"];
  root: string | undefined;
  instance: string[];
  scope: string;
}

export function viewOf(
  docs: Document[],
  active: string | null,
  circuitName: string,
  ancestors: CircuitPath["ancestors"],
): View {
  const doc = docs.find((d) => d.id === active) || null;
  const named = doc?.circuits.find((c) => c.name === circuitName);
  const circuit =
    named ?? doc?.circuits.find((c) => c.name === doc.main) ?? doc?.circuits[0];
  return {
    doc,
    circuit,
    ancestors: named ? ancestors : [],
    root: named ? (ancestors[0]?.circuit ?? circuit?.name) : circuit?.name,
    instance: named ? ancestors.map((step) => step.id) : [],
    scope: `${doc?.id}:${doc?.revision}:${circuit?.name}`,
  };
}

/** The view as of now; continuations compare it with the view they started in. */
export function currentView({
  documents,
  editor,
}: Pick<Stores, "documents" | "editor">): View {
  const { docs, active } = documents.getState();
  const { circuitName, ancestors } = editor.getState();
  return viewOf(docs, active, circuitName, ancestors);
}
