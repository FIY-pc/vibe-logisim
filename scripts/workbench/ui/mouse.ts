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
  mouseEdit,
} from "../../../apps/workbench/src/peripherals/mouse";
import { componentLabel } from "../../../apps/workbench/src/editor/componentLabels";
import {
  remember,
  recover,
  transferBindings,
} from "../../../apps/workbench/src/peripherals/binding";
import {
  canPress,
  isInstrument,
} from "../../../apps/workbench/src/peripherals/parts";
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
      tools: [
        { name: "Pin", label: "输入引脚", library: "7" },
        { name: "Constant", label: "常量", library: "7" },
      ],
    },
  ]);
  const mouse = palette
    .find((g) => g.section === "extension" && g.label === "外设")
    ?.tools.find((t) => t.mouse);
  assert(mouse?.extension);
  assert.equal(mouse.label, "鼠标输入");
  assert.equal(mouse.name, "Constant");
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
      ["Constant", "7", 200, 100, "8"],
      ["Constant", "7", 200, 130, "8"],
      ["Constant", "7", 200, 160, "5"],
      ["Constant", "7", 200, 190, "1"],
    ],
  );
  for (const [i, p] of pins.entries()) {
    assert.deepEqual(p.attributes, {
      value: "0x0",
      width: ["8", "8", "5", "1"][i],
      facing: "east",
      vibeMouse: JSON.stringify({
        version: 2,
        role: ["x", "y", "buttons", "valid"][i],
      }),
    });
  }
  delete pins[3].attributes.width;
  delete pins[0].attributes.facing;
  const target = crypto.randomUUID();
  pins[0].attributes.vibeMouse = JSON.stringify({
    version: 2,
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
    { output: "false" },
    { tristate: "false" },
    { value: "0x1" },
    { value: "" },
    { value: "0X00" },
    { vibeMouse: '{"version":1,"role":"buttons"}' },
    { vibeMouse: "{" },
    { vibeMouse: '{"version":2,"role":"buttons","target":"pad"}' },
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
  const missing = structuredClone(pins);
  delete missing[1].attributes.value;
  assert.deepEqual(mouseGroups(doc, missing), []);
  for (const value of ["0", "00", "0x0000"]) {
    missing[1].attributes.value = value;
    assert.equal(mouseGroups(doc, missing).length, 1);
  }
  const mixed = structuredClone(pins);
  mixed[2].library = "10";
  assert.deepEqual(
    mouseGroups(
      {
        ...doc,
        libraries: [...doc.libraries, { id: "10", descriptor: "#Wiring" }],
      },
      mixed,
    ),
    [],
  );
  assert.deepEqual(
    mouseGroups(doc, [
      ...pins,
      { ...pins[1], name: "Pin", id: "other", attributes: {} },
    ]),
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
      vibePicture: JSON.stringify({
        version: 1,
        label: "old",
        screenId: target,
      }),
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
  // Loading and copying old files must not consume or rewrite private drawing data.
  assert.equal(componentLabel(doc, display), "LED 点阵");
  assert.equal(isInstrument(doc, display), false);
  assert.equal(next[4].attributes.vibePicture, display.attributes.vibePicture);
  assert.equal(next[0].attributes.vibeMouse, pins[0].attributes.vibeMouse);
  assert.equal(symbolId(display), symbolId(componentKey(display)));
  assert(!("vibePicture" in componentKey(display).attributes));
  assert(!mouseArea(mouseGroups(doc, next)[0], next).screen);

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
    version: 2,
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
  // A legacy mouse remains a four-pin interface on its own sheet. Only
  // a new copy gets internal sources, the same mapping and a new screen id.
  const legacy = connected.map((p) => ({
    ...p,
    name: "Pin",
    attributes: {
      ...(p.attributes.width ? { width: p.attributes.width } : {}),
      output: "false",
      tristate: "false",
      vibeMouse: JSON.stringify({
        ...JSON.parse(p.attributes.vibeMouse),
        version: 1,
      }),
    },
  }));
  const old = { ...source, components: [...legacy, screen] };
  const original = structuredClone(old);
  const first = mouseIndex(doc, old.components);
  assert.equal(first.groups[0].data.version, 1);
  assert.deepEqual(first.expand(["p0"]), ["p0", "p1", "p2", "p3"]);
  assert.deepEqual(mouseGroups(doc, [pins[0], ...legacy.slice(1)]), []);
  assert.deepEqual(
    mouseGroups(doc, [...pins.slice(0, 2), legacy[2], pins[3]]),
    [],
  );
  const duplicate = preparePaste(
    doc,
    old,
    snapshot(doc, old, scene, [...box, "d"])!,
  ).components;
  assert.deepEqual(old, original);
  const upgraded = mouseGroups(doc, duplicate)[0];
  assert.equal(upgraded.data.version, 2);
  assert.deepEqual(mouseAxes(upgraded), mouseAxes(group));
  assert.deepEqual(upgraded.data.attachment, {
    ...attachment,
    screenId: displayDefinition(duplicate[4])!.screenId,
  });
  assert.notEqual(upgraded.data.attachment?.screenId, target);
  for (const p of duplicate.slice(0, 4)) {
    assert.equal(p.name, "Constant");
    assert.equal(p.attributes.value, "0x0");
    assert(!("output" in p.attributes || "tristate" in p.attributes));
  }
  const fragment = preparePaste(
    doc,
    old,
    snapshot(doc, old, scene, ["p0", "p2"])!,
  ).components;
  assert.deepEqual(fragment, [legacy[0], legacy[2]]);
  const ambiguous = {
    ...old,
    components: [...old.components, { ...legacy[1], id: "overlap" }],
  };
  assert.deepEqual(
    preparePaste(doc, old, snapshot(doc, ambiguous, scene, box)!).components,
    legacy,
  );
  for (const parts of [legacy, connected]) verifyMouseBinding(doc, parts);
  assert.equal(axisBits(0, 4294967295), 32);
  assert.equal(axisBits(-2147483648, 2147483647), 32);
  assert.equal(axisBits(-1, 2147483648), Infinity);
  assert.equal(axisBits(127, -128), 8);
  assert.equal(axisBits(9, 9), 4);
}

function verifyMouseBinding(base: Document, parts: Component[]) {
  const file = (components: Component[], revision: string): Document => ({
    ...base,
    main: "main",
    path: null,
    dirty: true,
    revision,
    circuits: [{ name: "main", attributes: {}, wires: [], components }],
  });
  const doc = file(parts, "before"),
    group = mouseGroups(doc, parts)[0];
  const mice = mouseIndex(doc, parts);
  assert.deepEqual(
    parts.filter((p) => isInstrument(doc, p)),
    [group.x],
  );
  assert(canPress(group.x, mice.byId));
  const fragment = file(parts.slice(0, 3), "fragment");
  assert.equal(isInstrument(fragment, parts[0]), group.data.version === 1);
  assert(
    !isInstrument(doc, {
      ...parts[0],
      name: "Constant",
      attributes: { value: "0x0" },
    }),
  );
  const source = {
    stamp: null,
    libraries: "same",
    profileKey: null,
    profile: null,
  };
  const binding = {
    pins: [group.x.id],
    commit: "",
    display: "",
    profile: null,
    layout: { positions: { p0: { x: 20, y: 30 } } },
  };
  assert(remember(doc, "main", source, binding));
  const config = mouseEdit(
    group,
    { ...group.data, label: "Rebound" },
    [11, 10],
  );
  assert(config.kind === "batch");
  const configured = structuredClone(parts);
  for (const edit of config.edits) {
    assert(edit.kind === "attributes");
    Object.assign(
      configured.find((c) => c.id === edit.id)!.attributes,
      edit.values,
    );
  }
  const edited = file(configured, "edited");
  transferBindings(doc, edited, { circuit: "main", edit: config });
  assert.deepEqual(recover(edited, "main", source), binding);
  const moved = file(
    configured.map((p, i) => ({
      ...p,
      id: "m" + i,
      location: { x: p.location.x + 10, y: p.location.y },
    })),
    "moved",
  );
  transferBindings(edited, moved, {
    circuit: "main",
    edit: { kind: "move", ids: mice.expand(["p0"]), delta: { x: 10, y: 0 } },
  });
  const rebound = recover(moved, "main", source);
  assert.deepEqual(rebound?.pins, ["m0"]);
  assert.deepEqual(rebound?.layout?.positions, { m0: { x: 20, y: 30 } });
  const replaced = file(
    structuredClone(moved.circuits[0].components),
    "replaced",
  );
  transferBindings(moved, replaced, {
    circuit: "main",
    edit: { kind: "delete", ids: ["m1"] },
  });
  assert.equal(recover(replaced, "main", source), null);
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
