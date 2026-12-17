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

export function displaySymbol(definition: DisplayDefinition = blankDisplay()) {
  const bounds = {
    x: 0,
    y: -60,
    width: 220,
    height: Math.max(130, 60 + 20 * definition.inputs.length),
  };
  return {
    bounds,
    ink: bounds,
    fixed: true,
    ops: [],
    ports: definition.inputs.map(({ width }, index) => ({
      index,
      width,
      direction: "input",
      x: 0,
      y: 20 * index,
    })),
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
