import assert from "node:assert/strict";
import {
  sourceRow,
  tableText,
  writeTable,
} from "../../../apps/workbench/src/editor/logicTableText";
import {
  tableDraft,
  emptyLogic,
} from "../../../apps/workbench/src/editor/logicDraft";
import { blankPage } from "../../../apps/workbench/src/editor/logicEntry";
import {
  inspectTable,
  type TableSource,
} from "../../../apps/workbench/src/editor/parseLogicTable";

export function verifyTableImport() {
  const read = (text: string, options: Partial<TableSource> = {}) =>
    inspectTable({ text, ...options }, emptyLogic, blankPage);
  const good = "A B S C\n0 0 0 0\n0 1 1 0\n1 0 1 0\n1 1 0 1";
  const bad = good.replace("1 1 0 1", "0 1 0 1");
  const expected = [
    ["S", "0110"],
    ["C", "0001"],
  ];
  const original = read(good);
  assert.deepEqual(original.edits, expected);
  assert.equal(original.inputs, "A B");
  assert.equal(original.outputs, "S C");
  assert.equal(original.header, true);
  // AB, AS and BS all cover 00..11. Even after AB is broken BS
  // still covers them, so finding a successful permutation hides the typo.
  const pairs = (text: string) => {
    const [header, ...rows] = text.split("\n").map((line) => line.split(" "));
    const valid: string[] = [];
    for (let a = 0; a < 4; a++)
      for (let b = a + 1; b < 4; b++)
        if (new Set(rows.map((row) => row[a] + row[b])).size === 4)
          valid.push(header[a] + header[b]);
    return valid;
  };
  assert.deepEqual(pairs(good), ["AB", "AS", "BS"]);
  assert.deepEqual(pairs(bad), ["BS"]);
  const rejected = read(bad);
  assert.equal(rejected.edits, undefined);
  assert.equal(rejected.inputs, "A B");
  assert.equal(rejected.line, 5);
  assert.match(rejected.error, /第 5 行.*01.*第 3 行重复/);
  assert.match(read(good, { count: 1 }).error, /1 个输入需要 2 行/);
  assert.match(read(good, { count: 3 }).error, /3 个输入需要 8 行/);
  assert(!read(good, { header: false }).edits);
  const earlier = { ...emptyLogic, inputs: "A B", outputs: "S C" };
  for (const prefix of ["A B S C\n", ""]) {
    const missing = inspectTable(
      { text: prefix + "0 0 0 0\n1 0 1 0" },
      earlier,
      blankPage,
    );
    assert.equal(missing.inputs, "A B");
    assert.match(missing.error, /需要 4 行/);
  }
  const plain = good.slice(8);
  assert.deepEqual(read(plain).edits, [
    ["Y1", "0110"],
    ["Y2", "0001"],
  ]);
  assert.deepEqual(read(plain, { outputs: "S C" }).edits, expected);
  assert.deepEqual(
    read("甲  乙    和\n  1 1  0 \n 1 0 X\n0 1  1 \n0 0 0").edits,
    [["和", "01x0"]],
  );
  const quoted =
    '\uFEFF"A","B", S ,C\r\n1,0,"1",0\r\n0,1,1,0\r\n1,1,0,1\r\n0,0,0,0\r\n';
  assert.deepEqual(read(quoted).edits, expected);
  assert.equal(sourceRow(quoted, 2, 2, true), 1);
  assert.equal(sourceRow(quoted, 2, 3, true), 3);
  assert.deepEqual(read(quoted.replaceAll(",", "\t")).edits, expected);
  assert.deepEqual(read("X,Y\r1,0\r0,1\r").edits, [["Y", "10"]]);
  const unfinished = tableDraft({
    ...emptyLogic,
    inputs: "A B",
    outputs: "S C",
  });
  const text = tableText(unfinished);
  assert.deepEqual(read(text.text).edits, [
    ["S", "xxxx"],
    ["C", "xxxx"],
  ]);
  const constant = tableText(tableDraft({ ...emptyLogic, outputs: "Y" }));
  assert.deepEqual(inspectTable(constant, emptyLogic, blankPage).edits, [
    ["Y", "x"],
  ]);
  const output = {
    ...unfinished,
    outputs: [
      { name: "和", column: "0100" },
      { name: "C", column: "0001" },
    ],
  };
  const changed = writeTable({ text: quoted, header: true, count: 2 }, output);
  assert.equal(
    changed.text,
    quoted.replace(" S ", " 和 ").replace('1,0,"1"', '1,0,"0"'),
  );
  assert.deepEqual(read(changed.text).edits, [
    ["和", "0100"],
    ["C", "0001"],
  ]);
  const bare = "  1 0   X 0\n0 1 1 0\n  1 1 0 1\n0 0 0 0  ";
  assert.equal(
    writeTable({ text: bare, header: false, count: 2 }, output).text,
    bare.replace("X", "0"),
  );
  for (const invalid of [
    "A B Y\n0 0 1\n1 0 1\n1 1 0",
    "A Y\n1 0\n0 1\n0 0",

    "0 ?\n1 0\n0 1",
    "0 1\n1 x\n\n",
    "A B Y\n0 0 1\n\n1 1 0",
    "A Y\n0 1\n1 =1",
    "A Y\n0 1\n1 -",
    "A Y\nx 1\n1 1",
    "A,Y\n0,1\n1,",
    "A Y\n0 1\n1 01",
    "A Y\n0,0\n1,1",
    'A,Y\n0,1\n1,"0',
    "A Y\n0 1\n1 0 1",
    "A,A\n0,0\n1,1",
    "0\n1",
    "A".repeat(33) + " B\n0 0\n1 1",
    "0".repeat(65537),
    good.replace("A B", "A 1"),
    good.replace("1 1 0 1", "1 1 0"),
    good.replace("S C", "S S"),
    "A Y Z B C D E F G H\n0 1 1 1 1 1 1 1 1 1\n1 0 0 0 0 0 0 0 0 0",
  ])
    assert(!read(invalid).edits, invalid.slice(0, 50));
  const gap = read("A\tB\tY\n0\t\t1\n0\t1\t1\n1\t0\t1\n1\t1\t0");
  assert.equal(gap.line, 2);
  assert.match(gap.error, /第 2 列为空/);
  assert(!read(good, { inputs: "A A" }).edits);
  assert(!read(good, { outputs: "S" }).edits);
  const sheet = {
    ...blankPage,
    blank: false,
    inputs: ["B", "A"],
    outputs: ["S"],
    comparable: ["S", "C"],
    connected: ["C"],
  };
  assert.match(
    inspectTable({ text: good }, emptyLogic, sheet).error,
    /可接的空输出/,
  );
  assert.deepEqual(
    inspectTable({ text: good }, { ...emptyLogic, compare: true }, sheet).edits,
    expected,
  );
  assert.equal(inspectTable({ text: plain }, emptyLogic, sheet).inputs, "");
  const large = Array.from(
    { length: 1024 },
    (_, i) =>
      i.toString(2).padStart(10, "0").split("").join(" ") + " 0 1 0 1 0 1 0 1",
  )
    .reverse()
    .join("\n");
  assert.equal(read(large).edits?.[7][1], "1".repeat(1024));
  assert(!read(large + "\n" + large).edits);
}
