import assert from "node:assert/strict";
import type { Transport } from "./simulation-client.mts";

/** Keep the full comparison suite for developers with the optional reader.
 * A clean installation verifies the missing-reader path separately. */
export async function installedSources(
  command: Transport,
  current = "2.16.2.2.jar",
  legacy = "2.15.0.2.exe",
) {
  const { runtime } = await command({ op: "status", summary: true });
  assert(runtime.available, "The standard Logisim-ITA 2.16 reader is required");
  return runtime.legacyAvailable ? [current, legacy] : [current];
}

// The 2.15 reader accepts a level-triggered flip-flop that 2.16 rejects.
export const legacySource =
  '<project source="2.15.0.2.exe" version="1.0"><lib desc="#Wiring" name="0"/><lib desc="#Memory" name="1"/><main name="main"/><options/><mappings/><toolbar/><circuit name="main"><comp lib="1" name="D Flip-Flop" loc="(300,100)"><a name="trigger" val="high"/></comp></circuit></project>';

export async function verifyLegacyReader(
  command: Transport,
  doc: { id: string; revision: string },
) {
  const { runtime } = await command({ op: "status", summary: true });
  const { id, revision } = doc;
  const scope = { id, revision, circuit: "main" };
  const observe = () => command({ op: "observe", ...scope });
  if (runtime.legacyAvailable) {
    const view = await observe();
    assert.match(view.runtime.reportedVersion, /^2\.15\./);
    assert(
      view.focus.components.some(
        (c: any) => c.factoryName === "D Flip-Flop" && c.storage === "delay",
      ),
      "2.15 flip-flop missing or not read as storage",
    );
    const info = await command({ op: "projectInfo", id, revision });
    assert.match(String(info.runtimeVersion), /^2\.15\./);
  } else {
    const help = /2\.15.*VIBE_LOGISIM_LEGACY_JAR/;
    await assert.rejects(observe(), help);
    await assert.rejects(command({ op: "render", ...scope }), help);
    const glyph = await command({
      op: "symbols",
      ...scope,
      symbols: [
        { library: "1", name: "D Flip-Flop", attributes: { trigger: "high" } },
      ],
    });
    assert.equal(glyph.symbols[0].requiredRuntime, "2.15");
    await assert.rejects(
      command({
        op: "simulationStart",
        documentId: id,
        revision,
        circuit: "main",
      }),
      help,
    );
  }
  assert.equal(
    (await command({ op: "source", id, revision })).xml,
    legacySource,
  );
}
