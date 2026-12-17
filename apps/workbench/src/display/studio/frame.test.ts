import test from "node:test";
import assert from "node:assert/strict";
import {
  parseDisplay,
  referencedAssets,
  serializeDisplay,
  validateDisplay,
  type DisplayDefinition,
  type DisplayLayer,
  type ShapeLayer,
} from "./definition.ts";
import { displayFrame, shapeTextSize } from "./frame.ts";
import { move, offset } from "./move.ts";
import {
  activeSelection,
  duplicate,
  replaceLayer,
  changeLayers,
} from "./layers.ts";

function panel(): DisplayDefinition {
  return {
    version: 1,
    size: [240, 120],
    inputs: [
      { name: "Count", width: 8 },
      { name: "Frame", width: 1 },
    ],
    update: { onChange: "Frame" },
    assets: {
      first: "images/icon.png",
      second: "images/icon2.png",
      unused: "unused.png",
    },
    layers: [
      {
        id: "label",
        kind: "text",
        x: 120,
        y: 40,
        size: 28,
        content: 'Total {Count:02X}{Count >= 10 ? "!" : ""}',
        color: { when: "Count >= 10", yes: "#ff0000", no: "#000000" },
      },
      {
        id: "track",
        kind: "rect",
        x: 24,
        y: 84,
        anchor: "left",
        width: "Count[3:0]*12",
        height: 8,
        fill: "#078265",
      },
      {
        id: "mark",
        kind: "group",
        x: "Count[3:0] * 4",
        y: 80,
        children: [
          {
            id: "icon",
            kind: "image",
            x: 20,
            y: 4,
            width: 10,
            height: 12,
            source: {
              index: "Count[7:4]",
              frames: { "0": null, "1": "first", "3": "second" },
            },
          },
        ],
      },
    ],
  };
}

test("the same text and accepted batch reconstruct the frame, with no history or cached coordinates", () => {
  const d = panel(),
    encoded = serializeDisplay(d);
  const restored = parseDisplay(encoded);
  assert.deepEqual(restored, d);
  assert.deepEqual(referencedAssets(restored), ["first", "second"]);
  for (const [Count, text, paint, width, x, asset] of [
    ["00000001", "Total 01", "#000000", 12, 24, undefined],
    ["00011010", "Total 1A!", "#ff0000", 120, 60, "first"],
    ["00110010", "Total 32!", "#ff0000", 24, 28, "second"],
  ] as const) {
    const [label, bar, marker] = displayFrame(restored, { Count });
    assert.deepEqual(
      [label.text, label.paint, bar.width, marker.x, marker.y, marker.asset],
      [text, paint, width, x, 84, asset],
    );
    assert.equal(!!marker.hidden, !asset);
    assert.equal(marker.imageNumber, parseInt(Count.slice(0, 4), 2));
  }
  const absent = displayFrame(restored, { Count: "00100000" })[2];
  assert.equal(absent.imageNumber, 2);
  assert.match(absent.issue!, /图号 2/);
  const [label, bar, mark] = displayFrame(restored, { Count: "xxxx0011" });
  assert.ok(label.issue);
  assert.equal(bar.width, 36);
  assert.equal(mark.x, 32);
  assert.ok(mark.issue);
  assert.equal(mark.imageNumber, undefined);
  assert.equal(serializeDisplay(restored), encoded);
});

test("input edits identify the affected layer while definition edits keep searchable IDs", () => {
  const d = panel();
  d.layers[0].name = "Score";
  d.inputs[0].name = "Total";
  assert.throws(() => validateDisplay(d, "inputs"), /Score.*Count/);
  assert.throws(() => validateDisplay(d), /label.*Count/);
});

test("absent readouts stay unavailable while valid slices show signed values", () => {
  const d = panel();
  d.layers = [
    {
      id: "n",
      kind: "text",
      x: 0,
      y: 0,
      size: 10,
      color: "#123456",
      content: "{Count[3:0]:s02d}",
    },
  ];
  for (const Count of [null, "-", "00001E10", "1111xxxx", "01"]) {
    const item = displayFrame(d, { Count })[0];
    assert.equal(item.text, "—");
    assert.equal(item.waiting, Count === null || Count === "-");
  }
  assert.equal(displayFrame(d, { Count: "00000000" })[0].text, "00");
  assert.equal(displayFrame(d, { Count: "xxxx1010" })[0].text, "-06");
});

test("a drag never commits its sample and explicit offsets include both conditional branches", () => {
  const layer: DisplayLayer = {
    ...panel().layers[0],
    x: "Count[0] ? 2 : 3",
    y: 40,
  };
  assert.equal(move(layer, 7, 0), layer);
  const moved = move(layer, 7, 2);
  assert.equal(moved.x, layer.x);
  assert.equal(moved.y, 42);
  const translated = move(layer, 7, 0, true);
  assert.equal(translated.x, "(Count[0] ? 2 : 3) + 7");
  assert.equal(offset(translated.x, -7), layer.x);
  assert.equal(
    offset("(Count[0]) ? 2 : (3) + 4", 2),
    "((Count[0]) ? 2 : (3) + 4) + 2",
  );
  assert.equal(move({ ...layer, x: "4*2" }, 8, 1).x, "4*2");
});

test("duplicate and edit only the intended member, removing an empty group", () => {
  const { layers } = panel();
  const a = layers[2],
    b = duplicate(a);
  assert.ok(a.kind === "group" && b.kind === "group");
  assert.notEqual(b.children[0].id, a.children[0].id);
  const next = replaceLayer([...layers, b], { ...b.children[0], x: 80 });
  assert.equal(next[2], a);
  assert.equal(b.children[0].x, 20);
  assert.ok(next[3].kind === "group" && next[3].children[0].x === 80);
  assert.deepEqual(
    changeLayers(next, b.children[0].id, () => []),
    layers,
  );
});

test("reject invalid external drawings before any image is requested or formula evaluated", () => {
  for (const change of [
    { size: [0, 120] },
    { update: { onChange: "Missing" } },
    { inputs: [{ name: "Q", width: 33 }] },
    { layers: [panel().layers[0], panel().layers[0]] },
    { layers: [{ ...panel().layers[0], x: "Count[8]" }] },
    { layers: [{ ...panel().layers[1], fill: "url(example)" }] },
    {
      layers: [
        {
          ...panel().layers[2],
          children: [{ ...panel().layers[2], id: "nested" }],
        },
      ],
    },
    { assets: {} },
    { assets: { first: "../outside.png", second: "b.png" } },
    { assets: { first: "https://example.org/image.png", second: "b.png" } },
  ])
    assert.throws(() => validateDisplay({ ...panel(), ...change }));
});

test("undoing an ungroup cannot combine a member and a top-level object", () => {
  const { layers } = panel();
  assert.deepEqual(activeSelection(layers, ["icon", "label"]), ["label"]);
  assert.deepEqual(activeSelection(layers, ["icon"]), ["icon"]);
  assert.deepEqual(activeSelection(layers, ["icon", "deleted"]), []);
});
test("only active shape properties depend on input values", () => {
  const d = panel();
  const style = {
    x: 1,
    y: 2,
    width: 3,
    height: 4,
    radius: "Count",
    fill: "#123456",
  };
  d.layers = [
    { ...style, id: "circle", kind: "ellipse" },
    {
      ...style,
      id: "edge",
      kind: "line",
      stroke: "#987654",
      fill: { when: "Count", yes: "#123456", no: "#654321" },
    },
    { ...style, id: "box", kind: "rect" },
  ];
  const [circle, line, box] = displayFrame(d, {});
  assert.equal(circle.issue, undefined);
  assert.equal(line.issue, undefined);
  assert.equal(line.paint, "#987654");
  assert.ok(box.issue);
});

const badge: ShapeLayer = {
  id: "badge",
  kind: "rect",
  x: 35,
  y: 40,
  width: 90,
  height: 32,
  fill: "#078265",
  content: "Q {Count:02X}",
};

test("shape labels follow the actual dimensions and fill without storing defaults", () => {
  const d = panel();
  d.layers = [
    {
      ...badge,
      width: "Count*3",
      fill: { when: "Frame", yes: "#f0df99", no: "#078265" },
    },
    {
      ...badge,
      id: "lamp",
      kind: "ellipse",
      size: "Count+1",
      bold: false,
      color: { when: "Frame", yes: "#123456", no: "#ffffff" },
    },
    {
      ...badge,
      id: "path",
      kind: "line",
      width: -80,
      height: 0,
      stroke: "#eeeeee",
    },
  ];
  const restored = parseDisplay(serializeDisplay(d));
  for (const [Count, Frame, text, size, color] of [
    ["00001000", "0", "Q 08", 6, "#ffffff"],
    ["00101110", "1", "Q 2E", 16, "#000000"],
  ] as const) {
    const [box, lamp, line] = displayFrame(restored, { Count, Frame });
    assert.deepEqual(
      [box.text, box.textSize, box.textColor],
      [text, size, color],
    );
    assert.deepEqual(
      [lamp.text, lamp.textSize, lamp.textColor],
      [text, parseInt(Count, 2) + 1, Frame === "1" ? "#123456" : "#ffffff"],
    );
    assert.equal(lamp.paint, badge.fill);
    assert.deepEqual(
      [line.text, line.textColor, line.textSize],
      [text, "#000000", 16],
    );
    assert.equal(shapeTextSize(0, -80), line.textSize);
    assert.equal(shapeTextSize(80, 1, true), line.textSize);
  }
  assert.deepEqual(restored, d);
});

test("long readings can shrink automatic type without overriding an explicit size", () => {
  const d = panel();
  d.inputs[0].width = 32;
  const oval = { ...badge, kind: "ellipse" as const, content: "{Count}" };
  d.layers = [oval, { ...oval, id: "fixed", size: 16 }];
  const [automatic, fixed] = displayFrame(d, { Count: "1".repeat(32) });
  assert.equal(automatic.text, "4294967295");
  assert.equal(automatic.textSize, 11);
  assert.equal(fixed.textSize, 16);
  assert.equal(displayFrame(d, { Count: "0".repeat(32) })[0].textSize, 16);
});

test("missing label values only blank their expressions, missing styles leave the shape", () => {
  const d = panel();
  d.layers = [
    { ...badge, content: "Q {Count:02X} / {Frame}" },
    { ...badge, id: "paused", size: "Count" },
    { ...badge, id: "negative", size: -1 },
    { ...badge, id: "empty", content: "", size: "Count" },
    {
      ...badge,
      id: "conditional",
      content: '{Frame ? "" : "off"}',
      size: "Count",
    },
    { ...badge, id: "collapsed", width: 0 },
  ];
  const [label, paused, negative, ...empty] = displayFrame(d, { Frame: "1" });
  assert.equal(label.text, "Q — / 1");
  assert(label.waiting);
  assert(paused.waiting);
  assert.match(negative.issue!, /字号/);
  for (const item of [paused, negative, ...empty]) {
    assert(!item.hidden);
    assert.equal(item.text, undefined);
    assert.equal(item.paint, badge.fill);
  }
  assert(empty.every((item) => !item.issue));
  assert.equal(
    displayFrame(d, { Frame: "0", Count: "00000000" })[0].text,
    "Q 00 / 0",
  );
});

test("shape labels validate optional styles and protect referenced inputs", () => {
  for (const field of [
    { content: "{" },
    { content: ["Q"] },
    { color: "#00" },
    { size: "?" },
    { bold: 1 },
  ])
    assert.throws(() =>
      validateDisplay({ ...panel(), layers: [{ ...badge, ...field }] }),
    );
  const d = panel();
  d.layers = [{ ...badge, name: "Score" }];
  d.inputs.shift();
  assert.throws(() => validateDisplay(d, "inputs"), /Score.*内容.*Count/);
  for (const field of ["size", "color", "content"])
    assert.throws(() =>
      validateDisplay({
        ...panel(),
        layers: [{ ...panel().layers[0], [field]: undefined }],
      }),
    );
});
