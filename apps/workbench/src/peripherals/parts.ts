import { isPicture, pictureTitle } from "./picture";
import { libraryDescriptor, componentLabel } from "../editor/componentLabels";
import type { Component, Document } from "../shared/types";

export function isInstrument(doc: Document, c: Component) {
  switch (libraryDescriptor(doc, c.library)) {
    case "#I/O":
      return (
        isPicture(c) || ["Button", "LED", "Hex Digit Display"].includes(c.name)
      );
    case "#Wiring":
      return c.name === "Pin" || c.name === "Probe";
    case "#Memory":
      return c.name === "Counter";
    default:
      return false;
  }
}

export function canPress(c: Component) {
  return (
    c.name === "Button" || (c.name === "Pin" && c.attributes.output !== "true")
  );
}

export function nameOf(doc: Document, c: Component) {
  return (
    pictureTitle(c) ||
    c.attributes.label ||
    (c.name === "Counter"
      ? "计数器 Q"
      : c.name === "Probe"
        ? "数字读数"
        : componentLabel(doc, c))
  );
}

// Even the numerical suffix of an anchor can change under an edit.
export function uniqueParts(parts: Component[]) {
  const key = (c: Component) =>
    JSON.stringify([c.location.x, c.location.y, c.name]);
  const seen = new Set<string>(),
    ambiguous = new Set<string>();
  for (const c of parts) {
    const k = key(c);
    if (seen.has(k)) ambiguous.add(k);
    seen.add(k);
  }
  return parts.filter((c) => !ambiguous.has(key(c)));
}

export function suggestedParts(parts: Component[]) {
  const visible = parts.filter((p) => p.name !== "Counter" && p.name !== "Pin");
  // A lamp added to a pin-driven circuit should not hide its switches.
  // Retain the dedicated controls if adding all pins would crowd the view.
  const pins = parts.filter((p) => p.name === "Pin");
  const missing = pins.filter(
    (pin) => !visible.some((p) => canPress(p) === canPress(pin)),
  );
  const chosen =
    visible.length + missing.length <= 12 ? [...visible, ...missing] : visible;
  return chosen.length <= 12 ? chosen.map((p) => p.id) : [];
}
