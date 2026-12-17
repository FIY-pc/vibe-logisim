import assert from "node:assert/strict";
import test from "node:test";
import { MissingInput, UnavailableInput } from "./formula.ts";
import { compileText } from "./text.ts";

const text = (s: string) =>
  compileText(s, [
    { name: "S", width: 16 },
    { name: "Q", width: 8 },
    { name: "X", width: 4 },
  ]);

test("one editable label mixes literal braces, formulas and formatted values", () => {
  const label = text("血量：{S[7:0]-100} / {S[15:8]} {{Q}} = 0x{Q:02X}");
  assert.equal(
    label.render({ S: "0110010010101111", Q: "00001010" }),
    "血量：75 / 100 {Q} = 0x0A",
  );
  assert.equal(
    label.render({ S: "0110010010001100", Q: "00000000" }),
    "血量：40 / 100 {Q} = 0x00",
  );
  assert.equal(text("{{{1/2}}}").render({}), "{0.5}");
  assert.equal(text("").render({}), "");
});

test("slices and conditional branches keep their colons even when a port name looks like a format", () => {
  const template =
    'Q { Q ? S[3:0] : X :04b} {Q ? 2 : X} {Q[0] ? "开{Q}" : "关: \\"Q\\""}';
  const label = text(template);
  assert.deepEqual(
    label.refs.map((r) => template.slice(r.start, r.end)),
    ["Q", "S[3:0]", "X", "Q", "X", "Q[0]"],
  );
  assert.equal(
    label.render({ Q: "00000001", S: "xxxxxxxxxxxx0101" }),
    "Q 0101 2 开{Q}",
  );
  assert.equal(label.render({ Q: "00000000", X: "0011" }), 'Q 0011 3 关: "Q"');
});

test("signed formatting uses the selected width and pads the magnitude", () => {
  const label = text("{ Q[3:0] :s02d} {Q:sX} {Q:03o} {Q:b} {Q:x}");
  assert.equal(label.render({ Q: "11111010" }), "-06 -6 372 11111010 FA");
  assert.throws(() => text("{Q + 1:s02d}"), /有符号/);
  assert.throws(() => text("{Q:65X}"), /64/);
  assert.throws(() => text("{Q:0d}"), /64/);
});

test("missing samples and runtime faults are isolated to each expression", () => {
  const label = text("{Q}: {S[0]} {S[1]} {1/0} {2+2}");
  const errors: unknown[] = [];
  assert.equal(
    label.render({ S: "00000000000000E0" }, (e) => errors.push(e)),
    "—: 0 — — 4",
  );
  assert.equal(errors.length, 3);
  assert(errors[0] instanceof UnavailableInput);
  assert.match(String(errors[1]), /错误/);
  assert.match(String(errors[2]), /除数/);
});

test("errors address the whole text and preserve missing input declarations", () => {
  assert.throws(
    () => text("血量：{Q} / {New}"),
    (e: unknown) =>
      e instanceof MissingInput &&
      e.input === "New" &&
      e.message.includes("第 11 个字符"),
  );
  assert.throws(() => text("Q: {Q + }"), /第 9 个字符/);
  for (const bad of [
    "{",
    "}",
    "{}",
    "a {Q",
    "x }",
    "{Q:{X}}",
    "{Q:Z}",
    "{Q ? 1}",
    '{Q ? "开" : 0}',
    "{Q[0:7]}",
    "{Q.valueOf()}",
  ])
    assert.throws(() => text(bad), Error, bad);
});
