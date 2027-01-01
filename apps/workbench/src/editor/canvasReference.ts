import type { LiveComponent } from "../../../../sdk/typescript/index.ts";
import { isDisplay, isVramDisplay } from "../display/device";
import { buttonData } from "../peripherals/button";
import type { View } from "../app/view";
import { live, mirrored, type SimulationState } from "../simulation/store";
import type { Bounds, Circuit, Document, Point } from "../shared/types";
import { instanceLevels, type CircuitPath } from "./circuitPath";
import { componentLabel } from "./componentLabels";
import { connectedPorts, type ConnectionIndex } from "./connectivity";
import type { Live } from "./paint";

type Item =
  | {
      id: string;
      kind: "component";
      name: string;
      location: Point;
      label?: string;
    }
  | { id: string; kind: "wire"; from: Point; to: Point };

type Value =
  | ({ id: string } & Pick<LiveComponent, "ports" | "input" | "display">)
  | { id: string; bits: string };

interface Stamp {
  runId: string;
  ticks: number;
  commandSequence: number;
}

export interface CanvasReference {
  id: string;
  revision: string;
  root: string;
  circuit: string;
  instance: string[];
  selection: string[];
  bounds: Bounds;
  label: string;
  items: Item[];
  sample?: Stamp & { values: Value[] };
}

export interface Readings extends Stamp {
  components: Record<string, LiveComponent>;
}

export type CaptureSelection = (
  wholeCircuit?: boolean,
) => { data: CanvasReference; image: Promise<Blob | null> } | undefined;

export interface ReferenceSource {
  opening?: symbol;
  ancestors: CircuitPath["ancestors"];
  current(): boolean;
  read(picture: Live | null): Readings | undefined;
}

/** Called on actual paint. Paint's maps are mutable; the merged component
 * records are replaced on update and can be retained without cloning a run. */
export function frameReadings(
  s: SimulationState,
  view: View,
  picture: Live | null,
): Readings | undefined {
  const { run, frame } = s;
  if (
    !picture ||
    !run ||
    !frame ||
    frame.clock.pending ||
    frame.clock.oscillating ||
    frame.clock.failure
  )
    return;
  const source = live(s, view) ? s : mirrored(s, view);
  if (source?.paint !== picture) return;
  return {
    runId: run.runId,
    ticks: frame.clock.ticks,
    commandSequence: frame.commandSequence,
    components: source.components,
  };
}

/** Wire paint only carries colors. Follow the native net's per-bit mapping
 * through splitters and tunnels. Unresolved or disagreeing contacts give no reading. */
function wireBits(id: string, index: ConnectionIndex, readings: Readings) {
  const bundleId = index.wires.get(id)?.bundleId;
  const bundle = bundleId && index.bundles.get(bundleId);
  if (
    !bundle ||
    !bundle.valid ||
    !bundle.width ||
    bundle.bitNets.length !== bundle.width
  )
    return;
  const bits = new Map<number, string>();
  for (const { component, end, pairs } of connectedPorts(
    index,
    bundle.bitNets,
  )) {
    const port = readings.components[component.componentId]?.ports[end.index];
    if (!port || port === "-") continue;
    if (end.width && end.width !== port.length) return;
    for (const { from, to } of pairs) {
      const bit = port[port.length - 1 - to];
      if (!bit || (bits.has(from) && bits.get(from) !== bit)) return;
      bits.set(from, bit);
    }
  }
  let text = "";
  for (let i = bundle.width - 1; i >= 0; i--) {
    const bit = bits.get(i);
    if (!bit) return;
    text += bit;
  }
  return text;
}

function short(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (/^(?:data:|https?:)|\\|\/\S|\S\//i.test(clean)) return "";
  const letters = Array.from(clean);
  return letters.length > 22 ? letters.slice(0, 21).join("") + "…" : clean;
}

function readable(bits: string) {
  if (bits.length <= 8) return bits;
  if (bits.length <= 32 && /^[01]+$/.test(bits))
    return (
      "0x" +
      parseInt(bits, 2)
        .toString(16)
        .toUpperCase()
        .padStart(Math.ceil(bits.length / 4), "0")
    );
  return bits;
}

/** Explicit field allowlist. In particular, never serialize component
 * attributes (ROM contents, images), file locations or the whole run. */
export function canvasReference(
  doc: Document,
  circuit: Circuit,
  ancestors: CircuitPath["ancestors"],
  selection: string[],
  bounds: Bounds,
  readings: Readings | undefined,
  connections: ConnectionIndex | null,
): CanvasReference {
  const ids = new Set(selection);
  const items: Item[] = [];
  const values: Value[] = [];
  let sampledDisplay = false;
  for (const part of circuit.components) {
    const { id, location } = part;
    if (!ids.has(id)) continue;
    const label = short(
      buttonData(doc, part)?.label ||
        part.attributes.label ||
        (part.name === "Text" && part.attributes.text) ||
        "",
    );
    const name =
      !part.library && !isDisplay(part) && selection.length === 1
        ? instanceLevels(doc, {
            circuitName: part.name,
            ancestors: [{ circuit: circuit.name, id }],
          })[1].text
        : componentLabel(doc, part);
    items.push({
      id,
      kind: "component",
      name: short(name) || "元件",
      location,
      ...(label ? { label } : {}),
    });
    const live = readings?.components[id];
    if (live) {
      const { ports, input, display } = live;
      // The picture carries the visible pixels. Keep the tick in the
      // caption without embedding a complete memory dump in the reference.
      sampledDisplay ||=
        !!display ||
        (isVramDisplay(part) &&
          "vram" in live &&
          typeof live.vram === "string");
      values.push({ id, ports, input, display });
    }
  }
  for (const { id, from, to } of circuit.wires) {
    if (!ids.has(id)) continue;
    items.push({ id, kind: "wire", from, to });
    const bits = readings && connections && wireBits(id, connections, readings);
    if (bits) values.push({ id, bits });
  }
  const circuitName = circuit.name;
  const route = instanceLevels(doc, { circuitName, ancestors }).map(
    ({ text }) => short(text) || "电路",
  );
  const place = route.length > 4 ? [route[0], "…", ...route.slice(-2)] : route;
  const first = items[0];
  const wireOnly = first && items.every((item) => item.kind === "wire");
  let signal = "";
  if (first?.kind === "wire" && items.length === 1) {
    const names = new Set<string>();
    for (const { name, library, attributes, location } of circuit.components) {
      if (
        !library ||
        (name !== "Pin" && name !== "Tunnel") ||
        !attributes.label
      )
        continue;
      if (
        [first.from, first.to].some(
          (p) => location.x === p.x && location.y === p.y,
        )
      ) {
        names.add(short(attributes.label));
      }
    }
    if (names.size === 1) signal = [...names][0];
  }
  const title = !first
    ? "框选区域"
    : items.length > 1 && !wireOnly
      ? `${items.length} 个对象`
      : first.kind === "wire"
        ? signal
          ? signal + " 导线"
          : "导线"
        : first.label || first.name;
  const v = values[0];
  let bits: string | undefined;
  if (v && values.length === items.length) {
    if ("bits" in v && values.every((x) => "bits" in x && x.bits === v.bits))
      bits = v.bits;
    if (
      "ports" in v &&
      items.length === 1 &&
      !v.display &&
      v.ports.length === 1
    )
      bits = v.ports[0];
  }
  const level =
    bits && bits !== "-" && bits.length <= 32
      ? " = " + readable(bits)
      : readings && items.length === 1 && sampledDisplay
        ? " · T" + readings.ticks
        : "";
  const reference: CanvasReference = {
    id: doc.id,
    revision: doc.revision,
    root: ancestors[0]?.circuit ?? circuitName,
    circuit: circuitName,
    instance: ancestors.map((step) => step.id),
    selection: [...selection],
    bounds,
    items,
    label: place.join(" › ") + " · " + title + level,
  };
  if (readings) {
    const { runId, ticks, commandSequence } = readings;
    reference.sample = { runId, ticks, commandSequence, values };
  }
  return reference;
}
