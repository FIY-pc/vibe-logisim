import assert from "node:assert/strict";
import test from "node:test";
import {
  type GroupLayer,
  type ImageLayer,
  type TextLayer,
} from "./definition.ts";
import { compile } from "./formula.ts";
import { remap, sourceFields, sources } from "./remap.ts";

const inputs = [
  { name: "D", width: 16 },
  { name: "Q", width: 8 },
  { name: "Q1", width: 8 },
  { name: "位置", width: 8 },
];
const image: ImageLayer = {
  id: "D",
  kind: "image",
  x: "D[3:0] * 3",
  y: "D[7:4] * 5",
  width: 8,
  height: 8,
  source: {
    index: "D[7] + D[0]",
    frames: { "0": null, "1": "D[0]", "2": "D" },
  },
};

test("two independent byte windows move the same image over every pair of inputs", () => {
  const copy = remap(image, inputs, "D[7:0]", "D[15:8]");
  assert.equal(copy.kind, "image");
  assert.deepEqual(copy.source, {
    index: "D[15] + D[8]",
    frames: { "0": null, "1": "D[0]", "2": "D" },
  });
  assert.deepEqual(remap(copy, inputs, "D[15:8]", "D[7:0]"), image);
  const [x1, y1, x2, y2] = [image.x, image.y, copy.x, copy.y].map(
    (v) => compile(v, inputs).evaluate,
  );
  for (let d = 0; d < 65536; d++) {
    const v = { D: d.toString(2).padStart(16, "0") };
    assert.equal(x1(v), (d & 15) * 3);
    assert.equal(y1(v), ((d >> 4) & 15) * 5);
    assert.equal(x2(v), ((d >> 8) & 15) * 3);
    assert.equal(y2(v), (d >> 12) * 5);
  }
});

const title: TextLayer = {
  id: "Q",
  name: "Q",
  kind: "text",
  x: 2,
  y: "Q[0]",
  size: "Q+10",
  color: { when: "Q[0]", yes: "#000000", no: "#ffffff" },
  content: 'Q{Q:sd}{Q[1] ? "Q[0]" : "Q"}',
};
const group: GroupLayer = {
  id: "g",
  kind: "group",
  x: "Q1[0] + Q [ 3 ] + Q[1] + Q",
  y: 12,
  visible: "Q",
  children: [
    title,
    {
      id: "lamp",
      kind: "ellipse",
      x: 0,
      y: 0,
      width: "Q",
      height: "Q[1]",
      fill: { when: "Q[1]", yes: "#ff0000", no: "none" },
      thickness: "Q[2]",
      angle: "Q[3]",
      opacity: "Q[0]",
    },
    { ...image, x: "Q[4]", source: "Q" },
  ],
};

test("whole ports include all formula fields while preserving names, literals, and resource keys", () => {
  const saved = structuredClone(group);
  const copy = remap(group, inputs, "Q", "位置");
  assert.equal(copy.kind, "group");
  assert.equal(copy.x, "Q1[0] + 位置 [ 3 ] + 位置[1] + 位置");
  assert.equal(copy.visible, "位置");
  assert.deepEqual(copy.children[0], {
    ...title,
    y: "位置[0]",
    size: "位置+10",
    color: { when: "位置[0]", yes: "#000000", no: "#ffffff" },
    content: 'Q{位置:sd}{位置[1] ? "Q[0]" : "Q"}',
  });
  assert.deepEqual(copy.children[1], {
    ...group.children[1],
    width: "位置",
    height: "位置[1]",
    angle: "位置[3]",
    opacity: "位置[0]",
    thickness: "位置[2]",
    fill: { when: "位置[1]", yes: "#ff0000", no: "none" },
  });
  assert.deepEqual(copy.children[2], { ...image, x: "位置[4]", source: "Q" });
  assert.deepEqual(group, saved);
});

test("whole input and equal-width slice can be exchanged without expanding a signed read", () => {
  const mapped = remap(title, inputs, "Q", " D[15:8] ");
  assert.equal(mapped.kind, "text");
  assert.equal(mapped.y, "D[8]");
  assert.equal(mapped.content, 'Q{D[15:8]:sd}{D[9] ? "Q[0]" : "Q"}');
  assert.deepEqual(remap(mapped, inputs, "D[15:8]", "Q"), title);
});

test("a narrower scope can update one bit without capturing other uses of that port", () => {
  assert.deepEqual(sources(title, inputs), ["Q", "Q[0]", "Q[1]"]);
  const y = sourceFields(group, inputs).find((f) => f.label.endsWith(" · Y"))!;
  assert.deepEqual(sources(group, inputs, y.value), ["Q", "Q[0]"]);
  assert.deepEqual(y.sources, ["Q", "Q[0]"]);
  const copy = remap(group, inputs, "Q[0]", "Q[4]", y.value);
  assert.deepEqual(copy, {
    ...group,
    children: [{ ...title, y: "Q[4]" }, ...group.children.slice(1)],
  });
});

test("a shape can remap its label separately from its dimensions and paint", () => {
  const lamp = {
    ...title,
    kind: "ellipse" as const,
    width: "Q",
    height: 10,
    fill: { when: "Q[0]", yes: "#123456", no: "none" },
  };
  const row = { ...group, children: [lamp] };
  const field = sourceFields(row, inputs).find((f) => f.value === "Q/content")!;
  const content = 'Q{位置:sd}{位置[1] ? "Q[0]" : "Q"}';
  assert.deepEqual(remap(row, inputs, "Q", "位置", field.value), {
    ...row,
    children: [{ ...lamp, content }],
  });
  assert.deepEqual(remap(lamp, inputs, "Q", "位置"), {
    ...lamp,
    width: "位置",
    y: "位置[0]",
    content,
    size: "位置+10",
    color: { when: "位置[0]", yes: "#000000", no: "#ffffff" },
    fill: { ...lamp.fill, when: "位置[0]" },
  });
});

test("partial matches and invalid endpoints reject the entire edit", () => {
  const saved = structuredClone(image);
  assert.throws(() => remap(image, inputs, "D[4:0]", "D[12:8]"), /Y.*跨出/);
  assert.throws(() => remap(image, inputs, "D[7:0]", "D[8:1]"), /重叠/);
  assert.throws(() => remap(image, inputs, "D[7:0]", "D[8]"), /位宽/);
  assert.throws(() => remap(image, inputs, "D[7:0]", "D[16:9]"), /16 位/);
  assert.throws(() => remap(image, inputs, "D[7:0]", "D[15:8]+1"), /连续/);
  assert.throws(() => remap(image, inputs, "D[7:0]", "missing"), /未定义/);
  assert.throws(() => remap(image, inputs, "Q", "Q1"), /没有读取/);
  assert.deepEqual(image, saved);
});
