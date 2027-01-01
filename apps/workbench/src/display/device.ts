import {
  adjustScreen,
  screenLayout,
  validPlacement,
  validScreenId,
  type Corner,
  type ScreenPlacement,
} from "./screenLayout.ts";
import {
  DISPLAY_DEFINITION_ATTRIBUTE,
  LEGACY_DISPLAY_DEFINITION_ATTRIBUTE,
  MAX_DISPLAY_DEFINITION_BYTES,
} from "../../../../sdk/typescript/index.ts";
import type { LiveComponent } from "../../../../sdk/typescript/index.ts";
import type { Circuit, Component, Edit, Point } from "../shared/types";
import {
  validVram,
  vramDefinition,
  vramScreens,
  type Vram,
  type VramKind,
} from "./vram.ts";

// Keep the original search term and serialized component identity.
export const CUSTOM_PANEL_LABEL = "自定义面板";
export const CUSTOM_PANEL_KEYWORDS =
  "显示器 屏幕 画面 图像 数字 文字 图形 Screen Custom Panel";

/** Electrical envelope only. The drawing editor validates the layer language. */
export interface DisplayDefinition {
  version: 1;
  vram?: Vram;
  size: [number, number];
  screen?: ScreenPlacement;
  screenId?: string;
  inputs: { name: string; width: number }[];
  update: "live" | { onChange: string };
  layers: unknown[];
  assets?: Record<string, string>;
}

export function blankDisplay(kind?: VramKind): DisplayDefinition {
  if (kind) return vramDefinition({ ...vramScreens[kind].initial });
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

export function visibleCircuitCount(circuits: readonly Circuit[]) {
  return circuits.filter((c) => !isDisplayCircuit(c)).length;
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
const memoryScreens = new WeakSet<Component>();

/** A damaged VRAM screen must not fall through to the layer editor. */
export function isVramDisplay(c: Component) {
  displayDefinition(c);
  return memoryScreens.has(c);
}

export function displayLabel(c: Component) {
  const screen = displayDefinition(c)?.vram;
  return screen
    ? vramScreens[screen.kind].label
    : isVramDisplay(c)
      ? "显存屏"
      : CUSTOM_PANEL_LABEL;
}

export function displayDefinition(c: Component): DisplayDefinition | null {
  if (!isDisplay(c)) return null;
  if (parsed.has(c)) return parsed.get(c)!;
  let result: DisplayDefinition | null = null;
  try {
    const d = JSON.parse(displayAttribute(c)) as DisplayDefinition;
    if (d && Object.hasOwn(d, "vram")) memoryScreens.add(c);
    const names = new Set<string>();
    if (
      d.version === 1 &&
      Array.isArray(d.size) &&
      d.size.length === 2 &&
      d.size.every((n) => Number.isInteger(n) && n > 0 && n <= 65535) &&
      (d.screenId === undefined || validScreenId(d.screenId)) &&
      (d.screen === undefined || validPlacement(d.screen)) &&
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
      (!memoryScreens.has(c) || validVram(d)) &&
      carrier(d.inputs.map((p) => p.width)) === c.name &&
      (c.attributes.facing ?? "east") === "east"
    )
      result = d;
  } catch {
    // A damaged definition must not silently switch to an unrelated pinout.
    if (/"vram"\s*:/.test(displayAttribute(c))) memoryScreens.add(c);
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

// Logisim reserves this space above the anchor regardless of screen size.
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

export function displaySymbol(
  definition: DisplayDefinition = blankDisplay(),
  position = definition.screen,
) {
  const ports = definition.inputs.map(({ width }, index) => ({
    index,
    width,
    direction: "input",
    x: 0,
    y: 20 * index,
  }));
  const labels = definition.inputs.map(({ name }) => pinLabel(name));

  const layout = screenLayout(definition.size, labels, position);
  return {
    ...layout,
    ink: layout.bounds,
    regions: layout.dock ? [layout.dock, layout.screen] : [layout.screen],
    fixed: true,
    ops: [],
    ports,
    labels,
  };
}

/** Dragging the connector (or a selection of several parts) is a normal
 * circuit move. A screen drag only changes this occurrence's artwork. */
export function screenDrag(part: Component, corner?: Corner) {
  const definition = displayDefinition(part);
  if (!definition) return;
  const { screen, dock } = displaySymbol(definition);
  if (!corner && !dock) return;
  return {
    part,
    definition,
    at: (delta: Point) => adjustScreen(screen, dock, delta, corner),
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
