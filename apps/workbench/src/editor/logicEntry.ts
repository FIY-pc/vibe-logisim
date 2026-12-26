import type { LogicRead } from "../../../../sdk/typescript/index.ts";
import type { Circuit, Document } from "../shared/types";
import type { GateOptions } from "../shared/settings";
import { libraryDescriptor } from "./componentLabels";
import type { LogicTarget } from "./store";
import {
  assignedNames,
  emptyLogic,
  names,
  type LogicFields,
} from "./logicDraft";

/** The scene and the file can disagree about e.g. whether a pin merely
 * touches a wire. Keep its label here, ask the host which pins it can use. */
export function selectedOutputs(
  doc: Document,
  circuit: Circuit,
  ids: string[],
) {
  if (!ids.length || ids.length > 8) return [];
  const labels: string[] = [];
  for (const id of ids) {
    const c = circuit.components.find((c) => c.id === id);
    if (
      !c ||
      c.name !== "Pin" ||
      libraryDescriptor(doc, c.library) !== "#Wiring" ||
      c.attributes.output !== "true" ||
      !c.attributes.label?.trim() ||
      labels.includes(c.attributes.label)
    )
      return [];
    labels.push(c.attributes.label);
  }
  return labels;
}

export interface SavedRequirement {
  target: LogicTarget;
  fields: LogicFields;
  appliedRevision?: string;
}
export const blankPage: LogicRead = {
  blank: true,
  feedback: false,
  inputs: [],
  outputs: [],
  connected: [],
  signals: [],
  comparable: [],
  parents: [],
};

export const canConnect = (sheet: LogicRead) =>
  !sheet.feedback && sheet.outputs.length > 0;

export function availablePageName(doc: Document) {
  const names = new Set(doc.circuits.map((c) => c.name));
  const base = "组合逻辑";
  let name = base;
  for (let i = 2; names.has(name); ++i) name = base + i;
  return name;
}

// A selected free output takes precedence over the destination of an older
// draft, even when that draft names exactly the same outputs.
export function independentPage(
  target: LogicTarget,
  sheet: LogicRead,
  previous = true,
) {
  if (sheet.blank) return false;
  if (!canConnect(sheet)) return true;
  if (
    target.outputs?.length &&
    target.outputs.every((name) => sheet.outputs.includes(name))
  )
    return false;
  return previous;
}

const requestedNames = (f: LogicFields) =>
  f.mode === "table" ? names(f.outputs) : Array.from(assignedNames(f.text));

/** Keep a requirement, never a preview. An automatic entry after application
 * checks what was made. Reopening after a repair retains the whole expected
 * result, including outputs that matched in the first failing row. */
export function initialRequirement(
  target: LogicTarget,
  sheet: LogicRead,
  gates: GateOptions,
  recent: SavedRequirement[],
): LogicFields {
  const matches = recent.filter(
    (r) =>
      r.target.id === target.id &&
      r.target.opening === target.opening &&
      r.target.circuit === target.circuit &&
      r.target.path === target.path,
  );
  const outputs = target.outputs?.every((name) =>
    sheet.comparable.includes(name),
  )
    ? target.outputs
    : [];
  const connected = outputs.some((name) => !sheet.outputs.includes(name));
  const check = (r: SavedRequirement) =>
    r.fields.compare || r.appliedRevision === target.revision;
  const compare = target.intent
    ? target.intent === "compare"
    : !!sheet.comparable.length &&
      ((!canConnect(sheet) && !!outputs.length) ||
        connected ||
        (!outputs.length && !!matches[0] && !!check(matches[0])));
  const saved = matches.find((r) => {
    if (!!check(r) !== compare) return false;
    if (!compare && r.target.revision !== target.revision) return false;
    const labels = requestedNames(r.fields);
    if (!outputs.length) return true;
    if (!outputs.every((name) => labels.includes(name))) return false;
    return labels.length === outputs.length || (compare && !target.intent);
  });
  if (saved) return { ...saved.fields, compare };
  const fill = compare || !connected ? outputs : [];
  return {
    ...emptyLogic,
    ...gates,
    compare,
    text: fill.map((name) => name + " = ").join("\n"),
  };
}
