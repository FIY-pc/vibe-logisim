import assert from "node:assert/strict";
import type {
  Component,
  Document,
} from "../../../apps/workbench/src/shared/types";
import {
  mouseGroups,
  mouseIndex,
  mousePlacement,
} from "../../../apps/workbench/src/peripherals/mouse";
import {
  initialPicture,
  pictureData,
} from "../../../apps/workbench/src/peripherals/picture";
import {
  snapshot,
  preparePaste,
} from "../../../apps/workbench/src/editor/useCanvasClipboard";
import {
  componentKey,
  symbolId,
} from "../../../apps/workbench/src/editor/symbols";
import { buildScene } from "../../../apps/workbench/src/editor/paint";
import { mouseSymbol } from "../../../apps/workbench/src/editor/mouseSymbol";
import {
  hitTest,
  insideBox,
} from "../../../apps/workbench/src/editor/geometry";
import { instrumentGroups } from "../../../apps/workbench/src/editor/palette";

export function verifyMouseEditor(base: Document) {
  const doc = {
    ...base,
    libraries: [
      { id: "7", descriptor: "#Wiring" },
      { id: "8", descriptor: "#I/O" },
      { id: "9", descriptor: "file#extra.circ" },
    ],
  };
  const palette = instrumentGroups(doc, [
    {
      id: "7",
      label: "线路",
      tools: [{ name: "Pin", label: "输入引脚", library: "7" }],
    },
  ]);
  const mouse = palette
    .find((g) => g.section === "extension" && g.label === "外设")
    ?.tools.find((t) => t.mouse);
  assert(mouse?.extension);
  assert.equal(mouse.label, "鼠标输入");
  const edit = mousePlacement(mouse.library, { x: 200, y: 100 });
  assert(edit.kind === "batch");
  const pins = edit.edits.map((part, i): Component => {
    assert(part.kind === "place");
    return { ...part, id: "p" + i };
  });
  assert.deepEqual(
    pins.map((c) => [
      c.name,
      c.library,
      c.location.x,
      c.location.y,
      c.attributes.width,
    ]),
    [
      ["Pin", "7", 200, 100, "8"],
      ["Pin", "7", 200, 130, "8"],
      ["Pin", "7", 200, 160, "5"],
      ["Pin", "7", 200, 190, "1"],
    ],
  );
  delete pins[3].attributes.width;
  delete pins[0].attributes.facing;
  const target = crypto.randomUUID();
  pins[0].attributes.vibeMouse = JSON.stringify({
    version: 1,
    role: "x",
    target,
    label: "Pad",
    maxX: 180,
  });
  const index = mouseIndex(doc, pins);
  assert.equal(index.groups.length, 1);
  assert.equal(index.groups[0].buttons.id, "p2");
  assert.deepEqual(index.expand(["p2", "w", "p3"]), [
    "p0",
    "p1",
    "p2",
    "p3",
    "w",
  ]);
  assert.deepEqual(index.compact(["p2", "w", "p3"]), ["p0", "w"]);
  assert(!("vibeMouse" in componentKey(pins[0]).attributes));
  assert.equal(symbolId(pins[0]), symbolId(componentKey(pins[0])));
  for (const p of pins) {
    assert.deepEqual(
      mouseGroups(
        doc,
        pins.filter((q) => q !== p),
      ),
      [],
    );
    assert.deepEqual(mouseGroups(doc, [...pins, { ...p, id: "overlap" }]), []);
  }
  for (const change of [
    { width: "1" },
    { facing: "west" },
    { tristate: "true" },
    { output: "true" },
    { vibeMouse: "{" },
    { vibeMouse: '{"version":1,"role":"buttons","target":"pad"}' },
  ]) {
    const attrs: Record<string, string> = { ...pins[2].attributes, ...change };
    assert.deepEqual(
      mouseGroups(
        doc,
        pins.map((p, i) => (i === 2 ? { ...p, attributes: attrs } : p)),
      ),
      [],
    );
  }
  assert.deepEqual(
    mouseGroups(
      doc,
      pins.map((p) => ({ ...p, library: "9" })),
    ),
    [],
  );
  const display: Component = {
    id: "d",
    name: "DotMatrix",
    library: "8",
    location: { x: 400, y: 100 },
    attributes: {
      inputtype: "row",
      matrixrows: "2",
      vibePicture: JSON.stringify({ ...initialPicture, screenId: target }),
    },
  };
  const circuit = { name: "main", components: [...pins, display], wires: [] };
  const scene = buildScene(
    circuit,
    (p) => {
      if (p === display) {
        const bounds = { x: 0, y: 0, width: 20, height: 10 };
        return {
          error: "",
          definition: null,
          picture: { bounds, ink: bounds, ports: [], ops: [] },
        };
      }
      const entry = mouseSymbol(index.groups[0], p);
      entry.picture!.ops = []; // No rasterizer in DOM tests.
      return entry;
    },
    new Set(),
  );
  for (const pin of pins) {
    const { x, y } = pin.location;
    assert(scene.wireStarts.has(x + "," + y));
    assert.deepEqual(
      index.compact([hitTest(scene, circuit, { x: x - 50, y })!]),
      ["p0"],
    );
  }
  const box = insideBox(scene, circuit, {
    x: 60,
    y: 80,
    right: 220,
    bottom: 220,
  });
  assert.deepEqual(index.compact(box), ["p0"]);
  const copy = snapshot(doc, circuit, scene, [...box, "d"])!;
  assert.equal(copy.count, 2);
  const next = preparePaste(doc, circuit, copy).components;
  const newTarget = pictureData(next[4])?.screenId;
  assert(newTarget && newTarget !== target);
  assert.equal(mouseGroups(doc, next)[0].data.target, newTarget);
  assert.notEqual(
    pictureData(preparePaste(doc, circuit, copy).components[4])?.screenId,
    newTarget,
  );
  const mouseOnly = preparePaste(
    doc,
    circuit,
    snapshot(doc, circuit, scene, box)!,
  ).components;
  assert.equal(mouseGroups(doc, mouseOnly)[0].data.target, target);
  const other = { ...display, id: "other", location: { x: 450, y: 200 } };
  const ambiguous = { ...circuit, components: [...circuit.components, other] };
  const partial = snapshot(doc, ambiguous, scene, [...box, "d"])!;
  const pasted = preparePaste(doc, ambiguous, partial).components;
  assert.notEqual(pictureData(pasted[4])?.screenId, target);
  assert.equal(mouseGroups(doc, pasted)[0].data.target, target);
  assert.equal(mouseGroups(doc, pins)[0].data.target, target);
  assert.equal(pictureData(display)?.screenId, target);
}
