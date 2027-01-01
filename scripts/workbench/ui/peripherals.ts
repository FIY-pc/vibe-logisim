import assert from "node:assert/strict";
import type { Document } from "../../../apps/workbench/src/shared/types";
import {
  portableArtwork,
  recover,
  remember,
  transferBindings,
} from "../../../apps/workbench/src/peripherals/binding";
import {
  parseProfile,
  portableProfile,
} from "../../../apps/workbench/src/peripherals/profile";

import {
  mouseSample,
  type MousePorts,
  pointerStream,
  mouseButtons,
  packMouse,
  pointerValues,
  pointerWord,
} from "../../../apps/workbench/src/peripherals/pointer";
import {
  rootStimuli,
  visibleStimuli,
} from "../../../apps/workbench/src/simulation/refresh";
import type { RunInfo } from "../../../sdk/typescript/index.ts";

export async function verifyPeripheralRecovery(base: Document) {
  const root = "main";
  const parts = [
    {
      name: "Pin",
      library: "0",
      id: "p",
      location: { x: 10, y: 10 },
      attributes: {},
    },
    ...[20, 30].map((x) => ({
      name: "Display",
      library: "1",
      id: "d" + x,
      location: { x, y: 10 },
      attributes: {},
    })),
  ];
  const file = (revision: string, components = parts): Document => ({
    ...base,
    main: root,
    path: "panel-recovery.circ",
    dirty: false,
    revision,
    libraries: [
      { id: "0", descriptor: "#Wiring" },
      { id: "1", descriptor: "file#displays.circ" },
    ],
    circuits: [{ name: root, wires: [], attributes: {}, components }],
  });
  const source = {
    stamp: "v1",
    libraries: "lib",
    profile: null,
    profileKey: null,
  };
  const initial = file("one");
  const panel = { pins: ["p"], display: "d20", commit: "", profile: null };
  assert(remember(initial, root, source, panel));
  const reopened = file("one");
  assert.deepEqual(recover(reopened, root, source), panel);
  const shifted = file(
    "two",
    parts.map((p) =>
      p.id === "d20" ? { ...p, id: "d40", location: { x: 40, y: 10 } } : p,
    ),
  );
  shifted.dirty = true;
  transferBindings(reopened, shifted, {
    circuit: root,
    edit: { kind: "move", ids: ["d20"], delta: { x: 20, y: 0 } },
  });
  const moved = { ...panel, display: "d40" };
  const unsaved = { ...source, stamp: null };
  assert.deepEqual(recover(shifted, root, unsaved), moved);
  const wired = { ...shifted, revision: "three" };
  transferBindings(shifted, wired, {
    circuit: root,
    edit: {
      kind: "wire",
      points: [
        { x: 40, y: 10 },
        { x: 50, y: 10 },
      ],
    },
  });
  assert.deepEqual(recover(wired, root, unsaved), moved);
  const gone = { ...wired, revision: "four" };
  transferBindings(wired, gone, {
    circuit: root,
    edit: { kind: "delete", ids: ["d40"] },
  });
  const replaced = { ...wired };
  transferBindings(gone, replaced, {
    circuit: root,
    edit: {
      kind: "place",
      location: { x: 40, y: 10 },
      name: "Display",
      library: "1",
      attributes: {},
    },
  });
  assert.equal(
    recover(replaced, root, unsaved),
    null,
    "an identical replacement has no inherited permissions",
  );
  for (const change of [
    { libraries: "changed" },
    { stamp: "v2" },
    { profileKey: "other" },
  ]) {
    remember(initial, root, source, panel);
    assert.equal(recover(file("one"), root, { ...source, ...change }), null);
    assert.equal(recover(file("one"), root, source), null);
  }
  remember(initial, root, source, panel);
  const replacement = file("one");
  const removed = file("deleted", parts.slice(1));
  removed.dirty = true;
  transferBindings(file("one"), removed, {
    circuit: root,
    edit: { kind: "delete", ids: ["p"] },
  });
  transferBindings(removed, replacement);
  assert.equal(
    recover(replacement, root, source),
    null,
    "a closed panel must not revive a replaced input",
  );
  const twins = file("one", [...parts, { ...parts[0], id: "other" }]);
  remember(initial, root, source, panel);
  assert.equal(recover(twins, root, source), null);
  const fresh = { ...file("one"), path: "portable-view.circ" };
  const position = { x: 18, y: 120 };
  const axis = { signal: "p", offset: 12, step: 3 };
  const picture = {
    image:
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    size: 12,
    x: axis,
    y: { ...axis, signal: "" },
    below: false,
  };
  const view = {
    items: ["p"],
    layout: { positions: { p: position }, picture },
  };
  const portable = { version: 1, revision: "one", views: { main: view } };
  const fromDisk = {
    ...source,
    artworkKey: "digest",
    artwork: JSON.stringify(portable),
  };
  assert.deepEqual(recover(fresh, root, fromDisk)?.layout, view.layout);
  assert.deepEqual(JSON.parse(portableArtwork(fresh)!), portable);
  const movedPin = {
    ...fresh,
    revision: "two",
    dirty: true,
    circuits: [
      {
        ...fresh.circuits[0],
        components: [
          { ...parts[0], id: "q", location: { x: 20, y: 10 } },
          ...parts.slice(1),
        ],
      },
    ],
  };
  transferBindings(fresh, movedPin, {
    circuit: root,
    edit: { kind: "move", ids: ["p"], delta: { x: 10, y: 0 } },
  });
  const updated = JSON.parse(portableArtwork(movedPin)!).views.main;
  assert.deepEqual(updated.items, ["q"]);
  assert.deepEqual(updated.layout.positions, { q: position });
  assert.deepEqual(updated.layout.picture.x, { ...axis, signal: "q" });
  assert.equal(updated.layout.picture.y.signal, "");
  assert.equal(
    recover({ ...fresh }, root, { ...fromDisk, artworkKey: "changed" }),
    null,
  );
  for (const [i, bad] of [
    { positions: { p: { ...position, x: 101 } } },
    {
      positions: {},
      picture: { ...picture, x: { ...axis, signal: "absent" } },
    },
    {
      positions: {},
      picture: { ...picture, image: "https://example.invalid/remote.png" },
    },
  ].entries()) {
    const other = { ...fresh, path: "invalid-" + i + ".circ" };
    assert.equal(
      recover(other, root, {
        ...fromDisk,
        artwork: JSON.stringify({
          ...portable,
          views: { main: { ...view, layout: bad } },
        }),
      }),
      null,
    );
    assert.equal(portableArtwork(other), undefined);
  }
  const preset = {
    version: 1,
    device: "Display",
    inputs: {},
    outputs: { Count: 4 },
    commit: "Count",
  };
  assert.equal(parseProfile(JSON.stringify(preset)).device, "Display");
  assert.equal(
    parseProfile(JSON.stringify({ ...preset, frequency: 65536 })).frequency,
    65536,
  );
  for (const frequency of [0, -1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => parseProfile(JSON.stringify({ ...preset, frequency })));
  }
  const shared = portableProfile(
    JSON.stringify({
      ...preset,
      local: "private",
      keyboard: {
        pin: "K",
        keys: [{ bits: "1", label: "Up", code: "KeyU", local: "private" }],
      },
    }),
  );
  assert(!JSON.stringify(shared).includes("private"));
  assert.equal(shared.keyboard?.keys[0].code, "KeyU");
  assert.throws(() =>
    parseProfile(JSON.stringify({ ...preset, inputs: { Count: 4 } })),
  );
  const screen = {
    width: 100,
    height: 100,
    step: [1, 1],
    origin: [0, 0],
    size: 8,
    xBits: 1,
    yBits: 1,
    scene: "Count",
    sprites: ["Count"],
    backgrounds: {},
    tiles: {},
  };
  const pointer = { pin: "Position", local: "private" };
  const description = { ...shared, screen, pointer };
  assert.deepEqual(portableProfile(JSON.stringify(description)).pointer, {
    pin: "Position",
  });
  for (const bad of [
    { ...description, screen: undefined },
    { ...description, pointer: { pin: "K" } },
    { ...description, pointer: { pin: " " } },
    { ...description, pointer: null },
    {
      ...description,
      screen: {
        ...screen,
        backgrounds: { 0: "https://example.invalid/test.png" },
      },
    },
  ])
    assert.throws(() => parseProfile(JSON.stringify(bad)));

  const rect = { left: 10.25, top: 12.5, width: 360, height: 180 };
  const ports: MousePorts = {
    version: 2,
    y: "y",
    buttons: "keys",
    valid: "valid",
    axes: [
      { start: 0, end: 127, width: 8 },
      { start: 0, end: 63, width: 8 },
    ],
  };
  for (const [dom, bus] of [
    [1, 1],
    [4, 2],
    [2, 4],
    [8, 8],
    [16, 16],
    [3, 5],
    [31, 31],
    [0, 0],
  ]) {
    assert.equal(mouseButtons(dom), bus);
    const word = packMouse(
      pointerWord(rect, 190.25, 102.5, Boolean(dom & 1)),
      dom,
    );
    assert.deepEqual(
      pointerValues("x", mouseSample(rect, 190.25, 102.5, dom, ports), ports),
      {
        x: "01000000",
        y: "00100000",
        keys: bus.toString(2).padStart(5, "0"),
        valid: "1",
      },
    );
    assert.equal(word & 0x3ffff, dom & 1 ? 0x38080 : 0x28080);
    assert.equal(
      pointerValues("in", word).in,
      word.toString(2).padStart(32, "0"),
    );
  }
  assert.deepEqual(pointerValues("x", packMouse(0, 31), ports), {
    x: "00000000",
    y: "00000000",
    keys: "00000",
    valid: "0",
  });
  assert.equal(pointerWord(rect, 10.25, 12.5, false), 0x20000);
  assert.equal(pointerWord(rect, 190.25, 102.5, true), 0x38080);
  assert.equal(pointerWord(rect, 520, -4, true), 0x300ff);
  assert.equal(pointerWord(rect, -10, 200, false), 0x2ff00);
  assert.equal(pointerWord({ ...rect, width: 0 }, 160, 100, true), 0);

  // A 60-column grid and a reversed signed range. Quantizing to a
  // byte first would lose column 1, and truncating the range would lose -128.
  const grid: MousePorts = {
    ...ports,
    axes: [
      { start: 0, end: 59, width: 6 },
      { start: 127, end: -128, width: 8 },
    ],
  };
  const sample = (p: MousePorts, x: number, y: number, buttons = 0) =>
    pointerValues(
      "x",
      mouseSample(
        { left: 0, top: 0, width: 720, height: 256 },
        x,
        y,
        buttons,
        p,
      ),
      p,
    );
  assert.deepEqual(sample(grid, 13, 128), {
    x: "000001",
    y: "11111111",
    keys: "00000",
    valid: "1",
  });
  assert.deepEqual(sample(grid, 721, 260, 3), {
    x: "111011",
    y: "10000000",
    keys: "00101",
    valid: "1",
  });
  const wide: MousePorts = {
    ...ports,
    axes: [
      { start: 0, end: 2 ** 32 - 1, width: 32 },
      { start: 2 ** 31 - 1, end: -(2 ** 31), width: 32 },
    ],
  };
  assert.deepEqual(sample(wide, 720, 256), {
    x: "1".repeat(32),
    y: "1" + "0".repeat(31),
    keys: "00000",
    valid: "1",
  });
  assert.deepEqual(pointerValues("x", 0, wide), {
    x: "0".repeat(32),
    y: "0".repeat(32),
    keys: "00000",
    valid: "0",
  });
  const fixed: MousePorts = {
    ...ports,
    axes: [
      { start: -1, end: -1, width: 1 },
      { start: 1, end: 0, width: 1 },
    ],
  };
  assert.deepEqual(sample(fixed, -1, 256), {
    x: "1",
    y: "0",
    keys: "00000",
    valid: "1",
  });

  // A slow host must never let an old drag overtake a release or cancel.
  const pending: number[] = [];
  const gate = Promise.withResolvers<number>();
  const stream = pointerStream((word) => {
    assert(typeof word === "number");
    pending.push(word);
    return gate.promise;
  });
  stream.move(0x20000);
  stream.move(0x20001);
  stream.edge(0x30002);
  stream.move(0x30003);
  stream.edge(0x20004);
  stream.edge(0x30005);
  stream.move(0x30006);
  stream.edge(0);
  stream.edge(0);
  gate.resolve(1);
  await gate.promise;
  assert.deepEqual(pending, [0x20000, 0x30002, 0x20004, 0x30005, 0]);
  stream.move(0x20010);
  stream.move(0x20011);
  stream.move(0x20012);
  await gate.promise;
  assert.deepEqual(pending.slice(5), [0x20010, 0x20012]);

  const liveInput = rootStimuli(file("one"), { rootCircuit: root } as RunInfo);
  const pressed = "00000000000000111000000010000000";
  liveInput.recordRootPins({ p: { input: true, bits: pressed } });
  assert.deepEqual(liveInput.snapshot(), { p: pressed });
  liveInput.transient("p");
  liveInput.record(
    { p: { control: "input", input: pressed, ports: [] } },
    true,
  );
  liveInput.recordRootPins({ p: { input: true, bits: pressed } });
  assert.deepEqual(liveInput.snapshot(), {});

  const pair = file("pair");
  const aux = { ...pair.circuits[0], name: "aux" };
  pair.circuits.push(aux);
  const inputs = visibleStimuli(pair, { rootCircuit: root } as RunInfo);
  const focus = { circuitName: root, ancestors: [] };
  const second = { circuitName: "aux", ancestors: [] };
  const frame = (circuit: string, input: string) => ({
    circuit,
    rootCircuit: circuit,
    components: { p: { control: "input" as const, input, ports: [] } },
    instancePath: [],
    full: true,
  });
  inputs.record(frame(root, "0"));
  // A still-loading or refused pane is not a reason to change the engine.
  assert.deepEqual(inputs.restore(pair, focus, second), { pins: { p: "0" } });
  inputs.record(frame("aux", "1"));
  inputs.record({ ...frame("aux", "0"), instancePath: ["nested"] });
  assert.deepEqual(inputs.restore(pair, focus, second), {
    pins: { p: "0" },
    independent: [{ circuit: "aux", mirror: true, pins: { p: "1" } }],
  });
  assert.deepEqual(inputs.restore(pair, focus), { pins: { p: "0" } });
  assert.deepEqual(inputs.restore(pair, second, focus), {
    pins: { p: "0" },
    independent: [{ circuit: "aux", mirror: false, pins: { p: "1" } }],
  });
  // A second edit can arrive before either pane returns to its root.
  // A new run must remember restored switches, and a reset must erase
  // all of them, including the root hidden behind a child instance.
  const saved = inputs.restore(pair, focus, second);
  const refreshed = visibleStimuli(
    pair,
    { rootCircuit: root } as RunInfo,
    saved,
  );
  refreshed.record({ ...frame("aux", "0"), instancePath: ["nested"] });
  refreshed.record({ ...frame(root, "1"), instancePath: ["child"] });
  assert.deepEqual(refreshed.restore(pair, focus, second), saved);
  refreshed.clear();
  assert.deepEqual(refreshed.restore(pair, focus, second), {
    pins: {},
    independent: [{ circuit: "aux", mirror: true, pins: {} }],
  });
  const resumed = visibleStimuli(
    pair,
    { rootCircuit: root } as RunInfo,
    inputs.restore(pair, second),
  );
  resumed.record(frame("aux", "0"));
  assert.deepEqual(resumed.restore(pair, second), {
    pins: { p: "0" },
    independent: [{ circuit: "aux", mirror: false, pins: { p: "0" } }],
  });
  inputs.retain({
    ...pair,
    circuits: [pair.circuits[0], { ...aux, components: [] }],
  });
  inputs.retain(pair);
  assert.deepEqual(inputs.restore(pair, focus, second), {
    pins: { p: "0" },
    independent: [{ circuit: "aux", mirror: true, pins: {} }],
  });
}
