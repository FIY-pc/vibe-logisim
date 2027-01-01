import { displayAttribute, isDisplay, isVramDisplay } from "../display/device";
import { parseDisplay, referencedAssets } from "../display/studio/definition";
import { readDisplayImage } from "../display/canvas/resources";
import { buttonData } from "../peripherals/button";
import type { Document } from "../shared/types";
import { command } from "../shared/transport";

// A browser cannot write sibling image files next to a downloaded circuit.
// Keep this copy limited to the source and the files its components actually use.
export async function downloadCircuit(doc: Document) {
  const { xml } = await command<{ xml: string }>({
    op: "source",
    id: doc.id,
    revision: doc.revision,
  });
  const paths = new Set<string>();
  for (const circuit of doc.circuits) {
    for (const part of circuit.components) {
      const icon = buttonData(doc, part)?.icon;
      if (icon) paths.add(icon);
      if (!isDisplay(part) || isVramDisplay(part)) continue;
      const drawing = parseDisplay(displayAttribute(part));
      for (const key of referencedAssets(drawing))
        paths.add(drawing.assets![key]);
    }
  }
  const link = document.createElement("a");
  if (paths.size) {
    const { zipSync, strToU8 } = await import("fflate");
    const entries: Record<string, Uint8Array> = Object.create(null);
    const name =
      doc.name
        .split(/[/\\]/)
        .pop()
        ?.replace(/\.circ$/i, "") || "circuit";
    entries[name + ".circ"] = strToU8(xml);
    for (const path of paths) {
      const data = await readDisplayImage(doc, path);
      entries[path] = Uint8Array.from(
        atob(data.slice(data.indexOf(",") + 1)),
        (c) => c.charCodeAt(0),
      );
    }
    const archive = zipSync(entries, { level: 0 });
    link.href = URL.createObjectURL(
      new Blob([archive], { type: "application/zip" }),
    );
    link.download = name + ".zip";
  } else {
    link.href = URL.createObjectURL(
      new Blob([xml], { type: "application/xml" }),
    );
    link.download = doc.name;
  }
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
