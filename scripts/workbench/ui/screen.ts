import assert from "node:assert/strict";
import {
  blankDisplay,
  displaySymbol,
  placeDisplay,
} from "../../../apps/workbench/src/display/device";
import {
  adjustScreen,
  validPlacement,
} from "../../../apps/workbench/src/display/screenLayout";
import { buildScene } from "../../../apps/workbench/src/editor/paint";
import {
  hitTest,
  insideBox,
} from "../../../apps/workbench/src/editor/geometry";

export function verifyScreenLayout() {
  const drawing = blankDisplay();
  drawing.inputs = Array.from({ length: 12 }, (_, i) => ({
    name: "D" + i,
    width: 1,
  }));
  const original = displaySymbol(drawing);
  assert(original.dock);
  assert.equal(original.ports[11].y, 220);
  const screen = adjustScreen(original.screen, original.dock, {
    x: -140,
    y: 220,
  });
  assert(screen);
  const placed = displaySymbol(drawing, screen);
  assert(placed.screen.x < 0 && placed.screen.y > 230);
  assert.deepEqual(placed.ports, original.ports);
  assert.equal(placed.screen.width, original.screen.width);
  // An upward resize can reach the connector but cannot cover it or shift
  // the opposite corner. Changing pixel dimensions also keeps the dock clear.
  const { dock, screen: box } = placed;
  assert(dock);
  const grown = adjustScreen(box, dock, { x: 200, y: -200 }, "ne");
  assert(grown);
  const large = displaySymbol(drawing, grown).screen;
  assert.equal(large.x, box.x);
  assert(large.y >= dock.y + dock.height);
  assert.equal(large.y + large.height, box.y + box.height);
  assert.equal(large.width / large.height, 16 / 9);
  assert.equal(adjustScreen(large, dock, { x: 0, y: 0 }, "se"), undefined);

  const tall = displaySymbol({ ...drawing, size: [1, 65535] }, grown);
  assert.equal(tall.screen.height, grown.extent);
  assert(tall.screen.y >= dock.y + dock.height);
  const far = { x: 130000, y: 130000, width: 60000, height: 60000 };
  const smaller = adjustScreen(far, null, { x: 50000, y: 50000 }, "nw");
  assert(smaller && validPlacement(smaller));
  assert.equal(smaller.x + smaller.extent, far.x + far.width);
  assert.equal(smaller.y + smaller.extent, far.y + far.height);

  const part = placeDisplay({ x: 300, y: 100 }, { ...drawing, screen });
  assert(part.kind === "place");
  const wire = { id: "w", from: { x: 250, y: 360 }, to: { x: 320, y: 360 } };
  const circuit = {
    name: "main",
    components: [{ ...part, id: "d" }],
    wires: [wire],
  };
  const scene = buildScene(
    circuit,
    () => ({ picture: placed, error: "", definition: null }),
    new Set(),
  );
  assert.equal(hitTest(scene, circuit, { x: 300, y: 320 }), "d");
  assert.equal(hitTest(scene, circuit, { x: 270, y: 430 }), "d");
  assert.equal(hitTest(scene, circuit, { x: 300, y: 360 }), "w");
  assert.equal(hitTest(scene, circuit, { x: 300, y: 350 }), null);
  // A later circuit part remains reachable in the gap. The opaque
  // display has priority where its picture actually covers that part.
  const overlap = {
    ...circuit,
    components: [...circuit.components, { ...part, id: "other" }],
  };
  scene.bounds.set("other", { x: 260, y: 345, width: 20, height: 100 });
  assert.equal(hitTest(scene, overlap, { x: 270, y: 350 }), "other");
  assert.equal(hitTest(scene, overlap, { x: 270, y: 430 }), "d");
  assert.deepEqual(
    insideBox(scene, circuit, { x: 240, y: 340, right: 330, bottom: 370 }),
    ["w"],
  );
  assert.deepEqual(
    insideBox(scene, circuit, { x: 200, y: 80, right: 400, bottom: 500 }),
    ["d", "w"],
  );
}
