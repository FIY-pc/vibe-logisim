import {
  blankDisplay,
  displayDefinition,
  placeDisplay,
  screenDrag,
} from "../../../apps/workbench/src/display/device";
import {
  mouseArea,
  screenArea,
} from "../../../apps/workbench/src/peripherals/mouseArea";
import {
  initialPad,
  padDrag,
  padEdit,
} from "../../../apps/workbench/src/editor/mouseLayout";
import assert from "node:assert/strict";
import type {
  Component,
  Document,
} from "../../../apps/workbench/src/shared/types";
import {
  type MouseGroup,
  mouseGroups,
  axisBits,
  mouseAxes,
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
  assert.deepEqual(index.compact(copy.components.map((c) => c.id)), [
    "p0",
    "d",
  ]);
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

  // The screen and its operation area are one link, scoped to a single circuit.
  const placement = placeDisplay(display.location, {
    ...blankDisplay(),
    screenId: target,
  });
  assert(placement.kind === "place");
  const screen = { ...placement, id: display.id };
  const connected = structuredClone(pins);
  const attachment = {
    screenId: target,
    x: 24,
    y: 48,
    width: 120,
    height: 110,
  };
  connected[0].attributes.vibeMouse = JSON.stringify({
    version: 1,
    role: "x",
    attachment,
    minY: 127,
    maxY: -128,
    maxX: 767,
  });
  connected[0].attributes.width = "10";
  const source = { ...circuit, components: [...connected, screen] };
  const group = mouseGroups(doc, connected)[0];
  assert.deepEqual(mouseAxes(group), [
    { start: 0, end: 767, width: 10 },
    { start: 127, end: -128, width: 8 },
  ]);
  verifyPadLayout(group);
  assert.equal(mouseArea(group, source.components).screen, screen);
  assert(!mouseArea(group, [screen, { ...screen, id: "other" }]).screen);
  const together = preparePaste(
    doc,
    source,
    snapshot(doc, source, scene, [...box, "d"])!,
  ).components;
  const clonedId = displayDefinition(together[4])?.screenId;
  assert(clonedId && clonedId !== target);
  assert.deepEqual(mouseGroups(doc, together)[0].data.attachment, {
    ...attachment,
    screenId: clonedId,
  });
  const alone = preparePaste(
    doc,
    source,
    snapshot(doc, source, scene, box)!,
  ).components;
  assert(!mouseGroups(doc, alone)[0].data.attachment);
  const screenOnly = preparePaste(
    doc,
    source,
    snapshot(doc, source, scene, ["d"])!,
  ).components;
  assert.equal(mouseArea(group, [screen, ...screenOnly]).screen, screen);
  assert.deepEqual(mouseGroups(doc, connected)[0].data.attachment, attachment);
  assert.equal(axisBits(0, 4294967295), 32);
  assert.equal(axisBits(-2147483648, 2147483647), 32);
  assert.equal(axisBits(-1, 2147483648), Infinity);
  assert.equal(axisBits(127, -128), 8);
  assert.equal(axisBits(9, 9), 4);
}

function verifyPadLayout(group: MouseGroup) {
  const screenId = group.data.attachment!.screenId;
  const placement = placeDisplay(
    { x: 400, y: 100 },
    {
      ...blankDisplay(),
      screenId,
      size: [320, 180],
      screen: { x: 80, y: -20, extent: 160 },
    },
  );
  assert(placement.kind === "place");
  const screen = { ...placement, id: "screen" };
  const area = mouseArea(group, [screen]);
  // Two logical pixels per circuit unit. Resizing the screen only affects
  // the projection. A pad gesture changes the pixel rectangle itself.
  assert.deepEqual(area.bounds, { x: 492, y: 104, width: 60, height: 55 });
  assert.deepEqual(
    screenArea(screen, area.region, { x: 90, y: 10, extent: 320 }).bounds,
    { x: 514, y: 158, width: 120, height: 110 },
  );
  // Moving just the screen or the entire display across both axes leaves
  // the attached pad on the same pixels.
  const drag = screenDrag(screen)!.at({ x: -600, y: -300 });
  const projected = screenArea(screen, area.region, drag);
  const shifted = { ...screen, location: { x: -200, y: -200 } };
  assert.deepEqual(projected.bounds, {
    x: -108,
    y: -196,
    width: 60,
    height: 55,
  });
  assert.deepEqual(projected.region, area.region);
  assert.deepEqual(mouseArea(group, [shifted]).bounds, projected.bounds);
  const corner = padDrag(group, area, area.bounds, 1, [], "nw");
  assert.deepEqual(corner.at({ x: 12, y: 5 })?.area.region, {
    x: 48,
    y: 58,
    width: 96,
    height: 100,
  });
  assert.deepEqual(corner.at({ x: -100, y: -100 })?.area.region, {
    x: 0,
    y: 0,
    width: 144,
    height: 158,
  });
  assert.deepEqual(corner.at({ x: 100, y: 100 })?.area.region, {
    x: 143,
    y: 157,
    width: 1,
    height: 1,
  });
  const grip = padDrag(group, area, { x: 522, y: 86 }, 1, []);
  const moved = grip.at({ x: 100, y: -30 })!;
  assert.deepEqual(moved.area.region, {
    x: 200,
    y: 0,
    width: 120,
    height: 110,
  });
  const detached = grip.at({ x: -600, y: -300 })!;
  assert(!detached.area.screen);
  assert.deepEqual(detached.area.bounds, {
    x: -193,
    y: -300,
    width: 230,
    height: 172,
  });
  const change = padEdit(detached);
  assert(change?.kind === "attributes");
  const data = JSON.parse(change.values.vibeMouse);
  assert(!data.attachment);
  assert.deepEqual(mouseAxes({ ...group, data }), mouseAxes(group));
  assert.deepEqual(mouseArea({ ...group, data }, [screen]), detached.area);

  // The pad remains within reach near the left edge. Dragging the lower
  // right corner toward its own socket must leave the opposite corner fixed.
  const view = { x: -40, y: -40, width: 640, height: 400 };
  const pad = initialPad(group.x.location, view);
  const standalone = { ...group, data: { ...data, pad } };
  const free = mouseArea(standalone, [screen]);
  assert(free.bounds.x >= view.x && free.bounds.y >= view.y);
  const resized = padDrag(standalone, free, free.bounds, 1, [], "se").at({
    x: 200,
    y: 30,
  })!.area.bounds;
  assert.equal(resized.x, free.bounds.x);
  assert.equal(resized.y, free.bounds.y);
  assert(resized.x + resized.width < 90);
}
