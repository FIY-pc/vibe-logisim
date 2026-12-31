import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

type Post = (request: Record<string, unknown>) => Promise<any>;

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

const leaf = `<project source="2.16.2.2.jar" version="1.0">
  <lib name="5" desc="#I/O"/><main name="Switch"/><circuit name="Switch">
    <comp lib="5" name="Button" loc="(140,100)">
      <a name="buttonDefinition" val='{"version":1,"width":100,"height":60,"radius":0.2,"color":"#2366ae","label":"Go","icon":"assets/key.png"}'/>
    </comp>
  </circuit></project>`;
const board = `<project source="2.16.2.2.jar" version="1.0">
  <lib name="0" desc="#Wiring"/><lib name="2" desc="file#parts/control.circ"/>
  <main name="Board"/><circuit name="Board">
    <comp lib="2" name="Switch" loc="(320,160)"/>
    <comp lib="0" name="Pin" loc="(60,80)"><a name="label" val="A"/></comp>
    <wire from="(60,80)" to="(160,80)"/>
    <comp lib="0" name="Pin" loc="(160,80)"><a name="label" val="Y"/><a name="output" val="true"/><a name="facing" val="west"/></comp>
  </circuit></project>`;

// Run also against relocated desktop resources on every platform. Restart
// after removing each sender: neither a cached library nor the old CWD can help.
export async function verifyRelocatedExport(
  post: Post,
  restart: () => Promise<void>,
  directory: string,
) {
  let source = path.join(directory, "原件");
  await mkdir(path.join(source, "parts/assets"), { recursive: true });
  await writeFile(path.join(source, "parts/assets/key.png"), png);
  await writeFile(path.join(source, "parts/control.circ"), leaf);
  await writeFile(path.join(source, "notes.txt"), "unrelated");
  // The same device can be converted as the root, but must not be
  // advertised as an interactive copy when it lives inside a library.
  const standalone = await post({
    op: "open",
    path: path.join(source, "parts/control.circ"),
  });
  const subset = await post({
    op: "projectExport",
    id: standalone.id,
    revision: standalone.revision,
  });
  assert.equal(subset.logisim?.status, "included");
  assert.equal(subset.verification.trial, "completed");
  const copy = unzipSync(Buffer.from(subset.data, "base64"));
  assert(
    Buffer.from(copy[subset.entry]).toString().includes("buttonDefinition"),
  );
  const converted = Buffer.from(copy[subset.logisim.entry]).toString();
  assert(
    converted.includes("VibeButton") &&
      converted.includes(png.toString("base64")),
  );
  assert(copy["logisim/libraries/vibe-peripherals.jar"]);
  const identity = { id: standalone.id, revision: standalone.revision };
  const preview = await post({ op: "projectExportPreview", ...identity });
  assert.deepEqual(preview.logisim, {
    status: "available",
    adjustedRefresh: false,
  });
  for (const target of ["logisim", "vibe"]) {
    const result = await post({
      op: "projectExport",
      ...identity,
      target,
      expected_libraries: preview.libraryRevision,
      expected_package: preview.packageRevision,
    });
    const files = unzipSync(Buffer.from(result.data, "base64"));
    const original = target === "logisim";
    assert.equal(
      result.entry,
      original ? "control.circ" : "project/control.circ",
    );
    assert.equal(
      result.verification.trial,
      original ? "externalLibraries" : "completed",
    );
    if (original) {
      assert.deepEqual(
        Object.keys(files).filter((file) => !file.startsWith("libraries/")),
        ["control.circ"],
      );
      assert(files["libraries/vibe-peripherals.jar"]);
      assert(files["libraries/README.txt"]);
      assert(files["libraries/project-version.json"]);
      assert.match(Buffer.from(files[result.entry]).toString(), /VibeButton/);
    } else {
      assert(
        !Object.keys(files).some(
          (file) => file.startsWith("logisim/") || file.endsWith(".jar"),
        ),
      );
      assert.equal(Buffer.from(files[result.entry]).toString(), leaf);
      assert(png.equals(files["project/assets/key.png"]));
    }
  }
  await post({
    op: "close",
    id: standalone.id,
    revision: standalone.revision,
    discard: false,
  });
  let file = path.join(source, "board.circ");
  await writeFile(file, board);
  let doc = await post({ op: "open", path: file });
  for (const recipient of ["收件 一", "return 二"]) {
    const result = await post({
      op: "projectExport",
      id: doc.id,
      revision: doc.revision,
    });
    assert.equal(result.verification.trial, "externalLibraries");
    assert.equal(result.logisim?.status, "unavailable");
    assert.match(result.logisim.reason, /电路库/);
    const payload = unzipSync(Buffer.from(result.data, "base64"));
    assert(!Object.keys(payload).some((file) => file.startsWith("logisim/")));
    assert.equal(payload["project/notes.txt"], undefined);
    assert(png.equals(payload["project/libraries/assets/key.png"]));
    const manifest = JSON.parse(
      Buffer.from(payload["project-version.json"]).toString(),
    );
    assert.equal(result.entry, manifest.entry);
    assert.equal(Object.keys(manifest.files).length, result.verification.files);
    const destination = path.join(directory, recipient);
    for (const [name, bytes] of Object.entries(payload)) {
      if (name !== "project-version.json")
        assert.equal(
          manifest.files[name],
          createHash("sha256").update(bytes).digest("hex"),
        );
      const output = path.resolve(destination, name);
      assert(output.startsWith(destination + path.sep));
      await mkdir(path.dirname(output), { recursive: true });
      await writeFile(output, bytes);
    }
    await rm(source, { recursive: true });
    await restart();
    source = destination;
    file = path.join(source, result.entry);
    doc = await post({ op: "open", path: file });
    const check = await post({
      op: "simulate",
      id: doc.id,
      revision: doc.revision,
      engine: "compatibility",
      circuit: "Board",
      vectors: [0, 1].map((bit) => ({
        inputs: { A: bit },
        expected: { Y: bit },
      })),
    });
    assert.equal(check.passed, 2);
  }
  console.log(
    "Verified two relocated exports with relocated circuit libraries, images and original-engine vectors.",
  );
}
