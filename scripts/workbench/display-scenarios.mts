import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

/** Export an unsaved draft, move its native copy away from the source, and
 * ask both original readers to load the resulting third-party library. */
export async function verifyDisplayExport(
  post: (request: any) => Promise<any>,
  directory: string,
  resources: string,
  compiled: boolean,
) {
  const bundled = await readFile(
    path.join(resources, "native/vibe-display.jar"),
  );
  const expected = unzipSync(bundled);
  const { artifacts } = JSON.parse(
    await readFile(path.join(resources, "config/runtime-lock.json"), "utf8"),
  );
  for (const [version, key] of [
    ["2.15.0.2.exe", "logisim-2.15"],
    ["2.16.2.2.jar", "logisim.jar"],
  ]) {
    const display = JSON.stringify({
      version: 1,
      label: "Picture",
      size: 40,
      image:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
      x: { offset: 60, step: -1 },
      y: { offset: 90, step: 2 },
    });
    const xml = `<project source="${version}" version="1.0">
      <lib name="5" desc="#I/O"/><main name="main"/><circuit name="main">
      <comp lib="5" name="DotMatrix" loc="(150,220)">
        <a name="inputtype" val="row"/><a name="matrixrows" val="2"/><a name="matrixcols" val="4"/>
        <a name="vibePicture" val='${display}'/>
      </comp></circuit></project>`;
    const { id, revision } = await post({
      op: "import",
      name: "screen.circ",
      xml,
    });
    const info = await post({ op: "projectInfo", id, revision });
    assert.equal(info.pictureExportAvailable, true);
    const result = await post({
      op: "projectExport",
      id,
      revision,
      native_display: true,
    });
    const files = unzipSync(Buffer.from(result.data, "base64"));
    const entry = result.entry.replace(/^project\//, "logisim/");
    assert.match(Buffer.from(files[result.entry]).toString(), /vibePicture/);
    assert.match(Buffer.from(files[entry]).toString(), /VibePicture/);
    const jar = files["logisim/libraries/vibe-display.jar"];
    if (!compiled) assert(bundled.equals(jar));
    const classes = unzipSync(jar);
    assert.deepEqual(Object.keys(classes).sort(), [
      "META-INF/MANIFEST.MF",
      "vibe/display/PictureLibrary$Display.class",
      "vibe/display/PictureLibrary.class",
    ]);
    for (const [name, bytes] of Object.entries(classes)) {
      assert.deepEqual(bytes, expected[name]);
      if (name.endsWith(".class"))
        assert.equal(Buffer.from(bytes).readUInt16BE(6), 52);
    }
    const target = path.join(directory, version);
    await mkdir(path.join(target, "libraries"), { recursive: true });
    await writeFile(path.join(target, "libraries/vibe-display.jar"), jar);
    const file = path.join(target, "screen.circ");
    await writeFile(file, files[entry]);
    const copy = await post({ op: "open", path: file });
    const sheet = { id: copy.id, revision: copy.revision, circuit: "main" };
    const view = await post({ op: "observe", ...sheet });
    assert.equal(view.runtime.jarSha256, artifacts[key].sha256);
    assert.equal(
      view.focus.components[0].factoryClass,
      "vibe.display.PictureLibrary$Display",
    );
    assert.equal(view.focus.components[0].ends.length, 2);
    assert.match(
      (await post({ op: "render", ...sheet })).image,
      /^data:image\/png;base64,/,
    );
  }
}
