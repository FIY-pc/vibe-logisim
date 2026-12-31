/** Native catalog, font persistence and atomic placement; synthetic circuits only. */
import assert from "node:assert/strict";
import { installedSources } from "./runtime-scenarios.mts";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

type Command = (request: any) => Promise<any>;
const entries = (node: any, tag: string) =>
  (node.children ?? []).filter((entry: any) => entry.tag === tag);
const attribute = (node: any, name: string) =>
  entries(node, "attribute").find(
    (entry: any) => entry.attributes.name === name,
  )?.attributes;

/** Browsing optional tools cannot add a library, change the source or
 * consume an undo step. Placing the first one must do both edits at once. */
async function verifyBuiltinPlacement(
  command: Command,
  directory: string,
  xml: string,
  legacy: boolean,
) {
  let doc = await command({ op: "import", name: "optional.circ", xml });
  const scope = () => ({
    id: doc.id,
    revision: doc.revision,
    circuit: doc.main,
  });
  const source = async () => (await command({ op: "source", ...scope() })).xml;
  const history = () => command({ op: "historyList", id: doc.id });
  const catalog = () => command({ op: "catalog", ...scope() });
  const current = await history();
  const before = await source(),
    start = scope();
  const group = await command({
    op: "builtinCatalog",
    ...scope(),
    library: "TTL",
  });
  const lib = group.attributes.id;
  assert(
    !doc.libraries.some(
      (entry: any) => entry.id === lib || entry.descriptor === "#TTL",
    ),
  );
  const chip = entries(group, "tool").find(
    (t: any) => t.attributes.name === "7402",
  );
  assert(chip && !chip.attributes.disabled);
  const ordinary = await catalog();
  assert(!entries(ordinary, "group").some((g: any) => g.attributes.id === lib));
  const preset = {
    name: "7402",
    library: "TTL",
    attributes: { facing: "east" },
  };
  const { template, picture, paletteIdentity } = await command({
    op: "builtinTemplate",
    ...scope(),
    ...preset,
  });
  assert.equal(entries(template, "comp")[0].attributes.lib, lib);
  assert(picture.ops.length > 0);
  assert.equal(picture.ports.length, 12);
  assert.deepEqual(
    picture.ports
      .filter((port: any) => port.direction === "output")
      .map((port: any) => [port.x, port.y])
      .sort(),
    (legacy
      ? [
          [50, 30],
          [110, 30],
          [130, -30],
          [70, -30],
        ]
      : [
          [10, 30],
          [70, 30],
          [90, -30],
          [30, -30],
        ]
    ).sort(),
  );
  const change = {
    kind: "placeBuiltin",
    ...preset,
    location: { x: -300, y: -200 },
  };
  const place = (edit: any) => command({ op: "edit", ...scope(), edit });
  await assert.rejects(place({ ...change, location: { x: 2147483640, y: 0 } }));
  await assert.rejects(place({ ...change, name: "Pin" }));
  await assert.rejects(place({ ...change, attributes: { facing: "invalid" } }));
  await assert.rejects(place({ kind: "batch", edits: [change] }));
  assert.equal(await source(), before);
  assert.deepEqual(await history(), current);
  doc = await place(change);
  assert.equal(doc.paletteIdentity, paletteIdentity);
  const after = await source();
  assert.equal((after.match(/#TTL/g) ?? []).length, 1);
  assert.equal(
    doc.libraries.find((item: any) => item.descriptor === "#TTL").id,
    lib,
  );
  assert.equal((await history()).entries.length, current.entries.length + 1);
  await assert.rejects(place(change));
  await assert.rejects(command({ op: "edit", ...start, edit: change }));
  assert.equal(await source(), after);
  doc = await place({ ...change, location: { x: 500, y: 200 } });
  assert.equal(((await source()).match(/#TTL/g) ?? []).length, 1);
  for (const expected of [after, before]) {
    doc = await command({ op: "undo", ...scope() });
    assert.equal(await source(), expected);
  }
  doc = await command({ op: "redo", ...scope() });
  assert.equal(await source(), after);
  const file = path.join(directory, legacy ? "legacy-ttl.circ" : "ttl.circ");
  doc = await command({ op: "save", ...scope(), path: file });
  await command({ op: "close", ...scope() });
  doc = await command({ op: "open", path: file });
  const placed = doc.circuits[0].components.find((c: any) => c.name === "7402");
  assert.equal(placed.library, lib);
  assert.deepEqual(placed.location, change.location);
  assert.equal(placed.id, "cm300_m200");
  const drawing = await command({
    op: "symbols",
    ...scope(),
    symbols: [
      { library: lib, name: placed.name, attributes: placed.attributes },
    ],
  });
  assert.deepEqual(drawing.symbols[0].ports, picture.ports);
  assert.equal(await readFile(file, "utf8"), after);
  await command({ op: "close", ...scope() });
  console.log(
    `Verified ${legacy ? "2.15" : "2.16"} TTL catalog, ghost, pinout, rejected placement, single-step declaration, repeat, undo/redo and saved symbol.`,
  );
}

export async function verifyNativeComponents(command: Command) {
  const directory = await mkdtemp(
    path.join(tmpdir(), "vibe-native-components-"),
  );
  try {
    const fresh = await command({ op: "new", name: "native-components.circ" });
    const freshSource = (await command({ op: "source", id: fresh.id })).xml;
    for (const version of await installedSources(
      command,
      "2.7.1",
      "2.15.0.2",
    )) {
      await verifyBuiltinPlacement(
        command,
        directory,
        freshSource.replace('source="2.7.1"', `source="${version}"`),
        version.startsWith("2.15."),
      );
      let doc = await command({
        op: "import",
        name: `native-${version}.circ`,
        xml: freshSource
          .replace('source="2.7.1"', `source="${version}"`)
          .replace(
            "</project>",
            '<circuit name="child"><comp lib="0" name="Pin" loc="(100,100)"/></circuit></project>',
          ),
      });
      const scope = () => ({
        id: doc.id,
        revision: doc.revision,
        circuit: "main",
      });
      const source = async () =>
        (await command({ op: "source", ...scope() })).xml;
      const edit = async (edit: any) => {
        await command({ op: "edit", ...scope(), edit });
        doc = await command({ op: "read", id: doc.id });
      };
      const catalog = await command({ op: "catalog", ...scope() });
      const library = (name: string) => {
        const hits = entries(catalog, "group").filter((group: any) =>
          entries(group, "tool").some(
            (tool: any) => tool.attributes.name === name,
          ),
        );
        assert.equal(
          hits.length,
          1,
          `${name} must be discoverable without a guessed library`,
        );
        return hits[0].attributes.id;
      };
      library("Text");
      const wiring = library("Pin");
      assert.equal(library("Probe"), wiring);
      assert.equal(library("child"), "");
      const template = (name: string, attributes = {}) =>
        command({
          op: "template",
          ...scope(),
          library: library(name),
          name,
          attributes,
        });
      const font = "SansSerif bold 18";
      assert.equal(
        attribute(await template("Text", { text: "Heading", font }), "font")
          ?.editable,
        "true",
      );
      for (const bad of [
        "SansSerif bold banana",
        "NoSuchFontForNativeCheck plain 18",
        "SansSerif bold 0",
      ]) {
        await assert.rejects(() => template("Text", { font: bad }), /font/);
      }
      const place = (name: string, x: number, y: number, attributes = {}) => ({
        kind: "place",
        name,
        library: library(name),
        location: { x, y },
        attributes,
      });
      const title = place("Text", 870, -10, {
        text: "Heading",
        font: "SansSerif bold 0",
      });
      const before = await source(),
        beforeRevision = doc.revision;
      const history = await command({ op: "historyList", id: doc.id });
      const batch = [
        ...Array.from({ length: 47 }, (_, i) =>
          place(
            "Probe",
            100 + i * 40,
            300,
            i === 0 ? { label: "probe", labelfont: font } : {},
          ),
        ),
        title,
      ];
      let failure: any;
      try {
        await edit({ kind: "batch", edits: batch });
      } catch (error) {
        failure = error;
      }
      assert(failure, "The invalid font must reject the whole batch");
      assert.match(failure.message, /第 48 项.*Text.*870, -10.*font/);
      assert.equal(
        await source(),
        before,
        "Rejected batch must leave source bytes unchanged",
      );
      assert.equal(
        (await command({ op: "read", id: doc.id })).revision,
        beforeRevision,
      );
      assert.deepEqual(
        await command({ op: "historyList", id: doc.id }),
        history,
      );
      for (const [edits, reason] of [
        [
          [place("Probe", 100, 100), place("Probe", 100, 100)],
          /第 2 项.*Probe.*100, 100.*相同元件/,
        ],
        [
          [place("Pin", 100, 100), place("Probe", 200, 100, { width: "8" })],
          /第 2 项.*Probe.*200, 100.*当前可编辑属性/,
        ],
      ] as const) {
        await assert.rejects(() => edit({ kind: "batch", edits }), reason);
        assert.equal(await source(), before);
        assert.deepEqual(
          await command({ op: "historyList", id: doc.id }),
          history,
        );
      }
      title.attributes = { text: "Heading", font };
      await edit({ kind: "batch", edits: batch });
      assert.equal(
        doc.circuits.find((c: any) => c.name === "main").components.length,
        48,
      );
      const text = () =>
        doc.circuits
          .find((c: any) => c.name === "main")
          .components.find((c: any) => c.name === "Text");
      assert.deepEqual(
        text().location,
        title.location,
        "No implicit relocation",
      );
      await edit({
        kind: "attributes",
        id: text().id,
        values: { font: "Serif italic 16" },
      });
      const afterFont = await source();
      await assert.rejects(
        () =>
          edit({
            kind: "attributes",
            id: text().id,
            values: { font: "Serif bold nope" },
          }),
        /font/,
      );
      assert.equal(
        await source(),
        afterFont,
        "Invalid font edit must not downgrade or mutate text",
      );
      await edit({
        kind: "batch",
        edits: [
          place("Pin", 100, 500, { label: "input", labelfont: font }),
          place("child", 400, 500, { label: "instance", labelfont: font }),
        ],
      });
      const properties = await command({
        op: "properties",
        ...scope(),
        component: text().id,
      });
      assert.equal(attribute(properties, "font")?.value, "Serif italic 16");
      assert.equal(attribute(properties, "font")?.editable, "true");
      const file = path.join(directory, `native-${version}.circ`);
      doc = await command({ op: "save", ...scope(), path: file });
      const saved = await readFile(file, "utf8");
      assert.match(saved, /Serif italic 16/);
      await command({ op: "close", id: doc.id, revision: doc.revision });
      doc = await command({ op: "open", path: file });
      assert.equal(text().attributes.font, "Serif italic 16");
      assert.deepEqual(text().location, title.location);
      for (const name of ["Pin", "Probe", "child"]) {
        const component = doc.circuits
          .find((c: any) => c.name === "main")
          .components.find((c: any) => c.name === name && c.attributes.label);
        assert.equal(
          component.attributes.labelfont,
          font,
          `${name} label font must survive reopening`,
        );
      }
      const observed = (await command({ op: "observe", ...scope() })).focus;
      assert.equal(
        observed.components.length,
        50,
        "Saved parts must load in the native runtime",
      );
      assert(observed.components.some((c: any) => c.factoryName === "Text"));
      assert(observed.components.some((c: any) => c.factoryName === "child"));
      const symbols = await command({
        op: "symbols",
        ...scope(),
        symbols: [
          {
            name: "Text",
            library: library("Text"),
            attributes: text().attributes,
          },
        ],
      });
      assert(
        symbols.symbols[0].ops.some(
          (op: any[]) =>
            op[0] === "F" && op[1] === "Serif" && op[2] === 2 && op[3] === 16,
        ),
        "Native drawing must use the saved font, style and size",
      );
      const simulation = await command({
        op: "simulate",
        ...scope(),
        vectors: [{ inputs: { input: 0 } }, { inputs: { input: 1 } }],
      });
      assert.equal(simulation.failed, 0);
      assert.equal(simulation.unchecked, 2);
      assert.equal(await readFile(file, "utf8"), saved);
      await command({ op: "close", id: doc.id, revision: doc.revision });
      console.log(
        `Verified native ${version}: Text/Pin/Probe/subcircuit discovery; font describe/place/edit/save/reopen; 48-item placement failure and atomic retry.`,
      );
    }
    await command({
      op: "close",
      id: fresh.id,
      revision: fresh.revision,
      discard: true,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
