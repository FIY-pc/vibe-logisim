import assert from "node:assert/strict";
import test from "node:test";
import { compile, type Values } from "./formula.ts";

const inputs = [
  { name: "Q", width: 4 },
  { name: "Q1", width: 32 },
  { name: "位置", width: 8 },
];
const parse = (source: number | string) => compile(source, inputs);

test("position is a pure function of the selected instance's unsigned bits", () => {
  const formula = parse("Q * 16 + 40");
  for (const [Q, x] of [
    ["0000", 40],
    ["0010", 72],
    ["0101", 120],
    ["1111", 280],
    ["0000", 40],
  ] as const)
    assert.equal(formula.evaluate({ Q }), x);
  const values = { Q1: "1".repeat(32), Q: "0011", 位置: "11110001" };
  assert.equal(parse("Q1").evaluate(values), 4294967295);
  assert.equal(parse("Q1[31]").evaluate(values), 1);
  assert.equal(parse("Q[1:0]").evaluate(values), 3);
  assert.equal(parse("Q[1] + Q[0]").evaluate(values), 2);
  assert.equal(parse("位置[7:4] - Q + 位置[3:0]").evaluate(values), 13);
});

test("source edits can distinguish a whole input from a bit range and similarly named inputs", () => {
  const source = " 位置[ 7 : 4 ] ? Q[0] : Q1 + Q ";
  const { refs } = parse(source);
  assert.deepEqual(
    refs.map(({ name, high, low, start, end }) => [
      name,
      high,
      low,
      source.slice(start, end),
    ]),
    [
      ["位置", 7, 4, "位置[ 7 : 4 ]"],
      ["Q", 0, 0, "Q[0]"],
      ["Q1", 31, 0, "Q1"],
      ["Q", 3, 0, "Q"],
    ],
  );
});

test("absent, unknown and erroneous bits never turn into zero", () => {
  const all = parse("Q");
  for (const value of [null, undefined, "-", "01", "10000", "x001", "E001"])
    assert.throws(() => all.evaluate({ Q: value }), /Q/);
  assert.throws(
    () => all.evaluate(Object.create({ Q: "0010" }) as Values),
    /Q/,
  );
  const partial = { Q: "Ex10" };
  assert.equal(parse("Q[1:0]").evaluate(partial), 2);
  assert.throws(() => parse("Q[2]").evaluate(partial), /未知/);
  assert.throws(() => parse("Q[3]").evaluate(partial), /错误/);
});

test("conditional and logical operators validate both branches but only evaluate live reads", () => {
  assert.equal(parse("1 || Q && 0").evaluate({}), 1);
  assert.equal(parse("0 && Q || !0").evaluate({}), 1);
  assert.equal(parse("Q[0] ? Q : Q[1] ? 7 : 1/0").evaluate({ Q: "xx10" }), 7);
  assert.equal(parse("1 ? 0 ? 2 : 3 : Q").evaluate({}), 3);
  assert.throws(() => parse("1 ? 7 : 未知"), /未定义输入/);
  assert.throws(() => parse("Q ? 1 : 1/0").evaluate({ Q: "0000" }), /除数/);
});

test("arithmetic, precedence, comparisons and invalid magnitudes", () => {
  assert.equal(parse(3).evaluate({}), 3);
  assert.equal(parse("-(1 + .5) + 12 % 5 * 8 / 2 / 2 - 1").evaluate({}), 1.5);
  assert.equal(
    parse("2 + 3 * 4 == 14 && 3 != 4 && 4 >= 4 && 2 <= 3").evaluate({}),
    1,
  );
  assert.equal(parse("4 > 4 || 2 < 1").evaluate({}), 0);
  for (const bad of ["Q * Q1 * Q1", "4 % 0", "1 / 0", "1e999", NaN, Infinity])
    assert.throws(
      () => parse(bad).evaluate({ Q: "1000", Q1: "1".repeat(32) }),
      /超出|除数/,
    );
});

test("invalid references, scripts, incomplete expressions and excessive nesting are rejected", () => {
  for (const bad of [
    "",
    " ",
    ".",
    "Q *",
    "Q ? 7",
    "(Q",
    "1 2",
    "Q[4]",
    "Q[0:2]",
    "Q[-1]",
    "Q[1:]",
    "Q[1.1]",
    "Q[Q]",
    "Q[0",
    "Date.now()",
    "Q.valueOf()",
    "Q = 1",
    "Q;Q",
    "()=>Q",
    "constructor",
    "-".repeat(500) + "1",
    "(".repeat(300) + "1" + ")".repeat(300),
    "1".repeat(4097),
  ])
    assert.throws(() => parse(bad), Error, bad);
  for (const width of [-1, 0, 1.5, 33])
    assert.throws(() => compile("D", [{ name: "D", width }]), /位宽/);
});
