import assert from "node:assert/strict";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { currentView } from "../../../apps/workbench/src/app/view";
import type { LogicRead } from "../../../apps/workbench/src/generated/LogicRead";
import type { Document } from "../../../apps/workbench/src/shared/types";
import { suggestedPinNames } from "../../../apps/workbench/src/editor/logicPinNames";
import { emptyLogic } from "../../../apps/workbench/src/editor/logicDraft";
import {
  availablePageName,
  blankPage,
  independentPage,
  initialRequirement,
  selectedOutputs,
} from "../../../apps/workbench/src/editor/logicEntry";

export function verifyLogicEntry(base: Document) {
  const pin = (label: string, lib = "12", output = "true") => ({
    id: label,
    name: "Pin",
    library: lib,
    location: { x: 20, y: 30 },
    attributes: { label, output },
  });
  const circuit = {
    name: "main",
    wires: [],
    components: [
      pin("X"),
      pin("S"),
      pin("C"),
      pin("A", "12", "false"),
      pin("External", "32"),
      pin(""),
    ],
  };
  const doc = {
    ...base,
    circuits: [circuit],
    libraries: [
      { id: "12", descriptor: "#Wiring" },
      { id: "32", descriptor: "file#Library.circ" },
    ],
  };
  for (const ids of [["wire", "S"], ["A"], ["S", "S"], ["External"], [""]])
    assert.deepEqual(selectedOutputs(doc, circuit, ids), []);
  const fresh = (id: string, x: number, y: number, output = false) => ({
    ...pin("", "12", String(output)),
    id,
    location: { x, y },
  });
  const untouched = [
    fresh("bottom", 20, 180),
    fresh("right", 220, 40),
    fresh("target", 400, 150, true),
    fresh("left", 60, 40),
    { ...pin("", "32"), id: "external" },
    { ...pin("B"), name: "Tunnel" },
    pin("A"),
    pin("Y"),
  ];
  const proposals = suggestedPinNames(doc, {
    ...circuit,
    components: untouched,
  });
  assert.deepEqual(proposals, {
    left: "C",
    right: "D",
    bottom: "E",
    target: "Y2",
  });
  assert.equal(untouched[0].attributes.label, "");
  assert.equal(
    suggestedPinNames(doc, { ...circuit, components: [pin("A"), pin("Y")] }),
    undefined,
  );
  const { actions, stores } = createWorkbench();
  stores.documents.getState().update(doc);
  const view = currentView(stores);
  actions.editor.select(view, ["S", "C"]);
  stores.shell.setState({ pending: 1 });
  actions.editor.openLogic(view);
  assert.equal(stores.editor.getState().logicTarget, null);
  stores.shell.setState({ pending: 0 });
  actions.editor.openLogic(view);
  const target = stores.editor.getState().logicTarget!;
  actions.editor.select(view, ["X"]);
  assert.deepEqual(target.outputs, ["S", "C"]);
  const sheet: LogicRead = {
    blank: false,
    feedback: false,
    inputs: ["A"],
    outputs: ["S", "C"],
    connected: ["X"],
    comparable: ["X", "S", "C"],
    signals: ["X"],
    parents: [],
  };
  const generate = { ...target, outputs: [], intent: "generate" as const };
  assert(!independentPage(generate, blankPage));
  assert(!independentPage(target, sheet));
  assert(independentPage(generate, sheet));
  assert(independentPage(generate, { ...sheet, outputs: [] }));
  assert(independentPage(target, { ...sheet, feedback: true }));
  assert.equal(
    availablePageName({
      ...doc,
      circuits: [
        circuit,
        { ...circuit, name: "组合逻辑" },
        { ...circuit, name: "组合逻辑2" },
      ],
    }),
    "组合逻辑3",
  );
  const pair = initialRequirement(target, sheet, emptyLogic, []);
  assert.equal(pair.compare, false);
  assert.equal(pair.text, "S = \nC = ");
  const mixed = { ...target, outputs: ["S", "X"] };
  const expected = initialRequirement(mixed, sheet, emptyLogic, []);
  assert.equal(expected.compare, true);
  assert.equal(expected.text, "S = \nX = ");
  assert.equal(
    initialRequirement({ ...mixed, intent: "generate" }, sheet, emptyLogic, [])
      .text,
    "",
  );
  assert.equal(
    initialRequirement(target, { ...sheet, feedback: true }, emptyLogic, [])
      .compare,
    true,
  );
  assert.equal(
    initialRequirement({ ...target, outputs: ["bad"] }, sheet, emptyLogic, [])
      .text,
    "",
  );
  assert.equal(
    initialRequirement({ ...target, intent: "compare" }, sheet, emptyLogic, [])
      .compare,
    true,
  );

  // Replaying one failure and then editing must preserve the entire
  // requirement for re-check, even when the selection contains just X.
  const text = "X = A\nS = !A";
  const recent = [{ target: mixed, fields: { ...expected, text } }];
  const repaired = { ...target, revision: "r2", outputs: ["X"] };
  assert.equal(
    initialRequirement(repaired, sheet, emptyLogic, recent).text,
    text,
  );
  assert.equal(
    initialRequirement(
      { ...repaired, opening: Symbol() },
      sheet,
      emptyLogic,
      recent,
    ).text,
    "X = ",
  );
  const generated = [
    { target, fields: { ...pair, text: "S = A" }, appliedRevision: "r2" },
  ];
  const check = initialRequirement(
    { ...repaired, outputs: [] },
    sheet,
    emptyLogic,
    generated,
  );
  assert(check.compare && check.text === "S = A");
  const undone = initialRequirement(
    { ...target, outputs: [] },
    sheet,
    emptyLogic,
    generated,
  );
  assert(!undone.compare && undone.text === "S = A");
  console.log(
    "PASS: logic commands target current native outputs, keep checked requirements through repair, forget reopened files and reject busy entries",
  );
}
