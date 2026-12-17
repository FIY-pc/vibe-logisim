import {
  DISPLAY_DEFINITION_ATTRIBUTE,
  LEGACY_DISPLAY_DEFINITION_ATTRIBUTE,
  MAX_DISPLAY_DEFINITION_BYTES,
} from "../generated/display.ts";
import type { LiveComponent } from "../generated/LiveComponent";
import type { Circuit, Component, Edit, Point } from "../shared/types";

/** Electrical envelope only. The drawing editor validates the layer language. */
export interface DisplayDefinition {
  version: 1;
  size: [number, number];
  inputs: { name: string; width: number }[];
  update: "live" | { onChange: string };
  layers: unknown[];
  assets?: Record<string, string>;
}

export function blankDisplay(): DisplayDefinition {
  return {
    version: 1,
    size: [320, 180],
    inputs: [{ name: "Q", width: 4 }],
    update: "live",
    layers: [],
  };
}

// Same passive, native subcircuit for every occurrence with the same pinout.
// Neither its name nor a label alone identifies a workbench display.
function carrier(widths: number[]) {
  return "VibeDisplay_" + (widths.join("_") || "0");
}

export function isDisplayCircuit(c: Circuit) {
  return c.displayCarrier === true;
}

/** Read the original drawing, including a damaged definition that needs repair. */
export function displayAttribute(c: Component) {
  return (
    c.attributes[DISPLAY_DEFINITION_ATTRIBUTE] ??
    c.attributes[LEGACY_DISPLAY_DEFINITION_ATTRIBUTE]
  );
}

export function isDisplay(c: Component) {
  return (
    c.library == null &&
    c.name.startsWith("VibeDisplay_") &&
    displayAttribute(c) !== undefined
  );
}

const parsed = new WeakMap<Component, DisplayDefinition | null>();

export function displayDefinition(c: Component): DisplayDefinition | null {
  if (!isDisplay(c)) return null;
  if (parsed.has(c)) return parsed.get(c)!;
  let result: DisplayDefinition | null = null;
  try {
    const d = JSON.parse(displayAttribute(c)) as DisplayDefinition;
    const names = new Set<string>();
    if (
      d.version === 1 &&
      Array.isArray(d.size) &&
      d.size.length === 2 &&
      d.size.every((n) => Number.isInteger(n) && n > 0 && n <= 65535) &&
      Array.isArray(d.layers) &&
      Array.isArray(d.inputs) &&
      d.inputs.length <= 64 &&
      d.inputs.every(({ name, width }) => {
        if (typeof name !== "string" || !name.trim() || names.has(name))
          return false;
        names.add(name);
        return Number.isInteger(width) && width >= 1 && width <= 32;
      }) &&
      (d.update === "live" || names.has(d.update.onChange)) &&
      carrier(d.inputs.map((p) => p.width)) === c.name &&
      (c.attributes.facing ?? "east") === "east"
    )
      result = d;
  } catch {
    // A damaged definition must not silently switch to an unrelated pinout.
  }
  parsed.set(c, result);
  return result;
}

/** Multi-line properties use XML text in Logisim. Keep the drawing readable
 * in a text editor and in history, without excluding large compact files. */
export function displaySource(definition: DisplayDefinition): string {
  const text = "\n" + JSON.stringify(definition, null, 2) + "\n";
  return new TextEncoder().encode(text).length <= MAX_DISPLAY_DEFINITION_BYTES
    ? text
    : JSON.stringify(definition);
}

export function placeDisplay(
  location: Point,
  definition: DisplayDefinition = blankDisplay(),
): Edit {
  return {
    kind: "place",
    name: carrier(definition.inputs.map((p) => p.width)),
    location,
    library: null,
    attributes: { [DISPLAY_DEFINITION_ATTRIBUTE]: displaySource(definition) },
  };
}

export function editDisplay(c: Component, next: DisplayDefinition): Edit {
  return {
    kind: "attributes",
    id: c.id,
    values: { [DISPLAY_DEFINITION_ATTRIBUTE]: displaySource(next) },
  };
}

// The native carrier still occupies its full rectangle when placing a new
// instance, even when its drawing fits in less space on the canvas.
export const displayCarrierOffset = { x: 0, y: -60 };

function pinLabel(name: string) {
  const glyphs = Array.from(name);
  const advance = (s: string) => (s.codePointAt(0)! < 128 ? 6 : 10);
  let width = glyphs.reduce((w, char) => w + advance(char), 0);
  if (width <= 60) return { text: name, width };
  // Keep the suffix so that consecutive numbered pins remain distinct.
  width += advance("…");
  while (width > 60) width -= advance(glyphs.splice(-3, 1)[0]);
  glyphs.splice(-2, 0, "…");
  return { text: glyphs.join(""), width };
}

export function displaySymbol(definition: DisplayDefinition = blankDisplay()) {
  const ports = definition.inputs.map(({ width }, index) => ({
    index,
    width,
    direction: "input",
    x: 0,
    y: 20 * index,
  }));
  const labels = definition.inputs.map(({ name }) => pinLabel(name));

  // Stay inside the native carrier (220 wide, starting 60 above pin 0).
  // Hug the actual screen and pins so the selection box matches the outline.
  const [w, h] = definition.size;
  const height = Math.max(130, 20 * ports.length - displayCarrierOffset.y);
  const mid = height / 2 + displayCarrierOffset.y;
  const inset = 5;
  const edge = 220 - inset;
  const maxHeight = Math.min(height - 2 * inset, ((edge - 9) * h) / w);
  // The pins above and below the screen have an entire row for their names.
  const left = ports.reduce(
    (x, { y }, i) =>
      Math.abs(y - mid) > Math.max(10, maxHeight / 2) + 7
        ? x
        : Math.max(x, 9 + labels[i].width + inset),
    9,
  );
  const scale = Math.min((edge - left) / w, (height - 2 * inset) / h);
  // Leave room for the empty-state hint on tall or very wide displays.
  const half = Math.max(10, (scale * h) / 2);
  const width = Math.min(
    220,
    Math.ceil(left + Math.max(90, scale * w) + inset),
  );
  const top = Math.min(
    -10,
    Math.max(displayCarrierOffset.y, Math.floor(mid - half - inset)),
  );
  const bottom = Math.max(
    20 * ports.length - 10,
    Math.min(height + displayCarrierOffset.y, Math.ceil(mid + half + inset)),
  );
  const bounds = {
    x: 0,
    y: top,
    width,
    height: bottom - top,
  };
  return {
    bounds,
    ink: bounds,
    fixed: true,
    ops: [],
    ports,
    labels,
    screen: {
      x: (width - inset + left - scale * w) / 2,
      y: mid - (scale * h) / 2,
      width: scale * w,
      height: scale * h,
    },
  };
}

/** Never substitute the raw ports. They can have changed since reception. */
export function displayValues(
  definition: DisplayDefinition,
  live?: LiveComponent | null,
): Record<string, string | null> {
  const values = live?.display;
  return Object.fromEntries(
    definition.inputs.map(({ name, width }, index) => {
      const value = values?.[index];
      return [
        name,
        values?.length === definition.inputs.length &&
        value?.length === width &&
        /^[01xE]+$/.test(value)
          ? value
          : null,
      ];
    }),
  );
}
