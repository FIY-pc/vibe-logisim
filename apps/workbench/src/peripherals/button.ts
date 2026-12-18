import { buttonKeyCode } from "./buttonKeys.ts";
import type { Component, Document, Edit, Point } from "../shared/types";

export interface ButtonDefinition {
  version: 1;
  width: number;
  height: number;
  /** Fraction of half the shorter side, from square corners to a capsule. */
  radius: number;
  color: string;
  label: string;
  key?: string;
  icon?: string;
}

export const blankButton: ButtonDefinition = {
  version: 1,
  width: 100,
  height: 60,
  radius: 0.32,
  color: "#e7edf6",
  label: "",
};

// Match the document reader before activating a key from an external file.
const buttonFields = new Set([...Object.keys(blankButton), "key", "icon"]);
const definitions = new WeakMap<Component, ButtonDefinition>();
export function buttonData(
  doc: Pick<Document, "libraries">,
  c: Component,
): ButtonDefinition | undefined {
  if (
    c.name !== "Button" ||
    !c.library ||
    !c.attributes.buttonDefinition ||
    !doc.libraries.some((l) => l.id === c.library && l.descriptor === "#I/O")
  )
    return;
  const known = definitions.get(c);
  if (known) return known;
  try {
    const d = JSON.parse(c.attributes.buttonDefinition);
    if (
      d?.version !== 1 ||
      Object.keys(d).some((field) => !buttonFields.has(field)) ||
      !Number.isInteger(d.width) ||
      d.width % 10 ||
      d.width < 60 ||
      d.width > 1000 ||
      !Number.isInteger(d.height) ||
      d.height % 20 ||
      d.height < 40 ||
      d.height > 1000 ||
      !Number.isFinite(d.radius) ||
      d.radius < 0 ||
      d.radius > 1 ||
      typeof d.color !== "string" ||
      !/^#[0-9a-f]{6}$/i.test(d.color) ||
      typeof d.label !== "string" ||
      Array.from(d.label).length > 18 ||
      /[\u0000-\u001f\u007f-\u009f]/.test(d.label) ||
      (d.key !== undefined &&
        (typeof d.key !== "string" || !buttonKeyCode(d.key))) ||
      (d.icon !== undefined &&
        (typeof d.icon !== "string" ||
          /(^[\\/]|:|(^|[\\/])\.\.([\\/]|$))/.test(d.icon)))
    )
      return;
    definitions.set(c, d);
    return d;
  } catch {
    // A foreign or malformed extension must not replace a native button.
    return;
  }
}

export const buttonAttributes = (d: ButtonDefinition) => ({
  buttonDefinition: "\n" + JSON.stringify(d, null, 2) + "\n",
});

export const buttonEdit = (c: Component, d: ButtonDefinition): Edit => ({
  kind: "attributes",
  id: c.id,
  values: buttonAttributes(d),
});

export const buttonPin = 10;

export function buttonBounds(d: ButtonDefinition) {
  return {
    x: -d.width - buttonPin,
    y: -d.height / 2,
    width: d.width,
    height: d.height,
  };
}

export function onKeycap(d: ButtonDefinition, at: Point, p: Point) {
  const r = (d.radius * Math.min(d.width, d.height)) / 2;
  const x = Math.abs(p.x - (at.x - buttonPin - d.width / 2));
  const y = Math.abs(p.y - at.y);
  return (
    Math.hypot(
      Math.max(0, x - d.width / 2 + r),
      Math.max(0, y - d.height / 2 + r),
    ) <= r
  );
}

export type ButtonGrip = "nw" | "w" | "sw" | "n" | "s" | "radius";

export function radiusTravel(d: ButtonDefinition) {
  return Math.max(8, Math.min(d.height / 2, d.width / 2 - 22));
}

// The only terminal is fixed. Grid steps at either vertical edge are mirrored.
export function resizeButton(
  d: ButtonDefinition,
  at: Point,
  grip: ButtonGrip,
  delta: Point,
) {
  if (grip === "radius")
    return {
      ...d,
      radius:
        Math.round(
          Math.max(0, Math.min(1, d.radius + delta.x / radiusTravel(d))) * 100,
        ) / 100,
    };
  const width = grip.includes("w")
    ? Math.min(
        1000,
        Math.max(60, d.width - 10 * Math.round(delta.x / 10)),
        Math.max(d.width, at.x - buttonPin),
      )
    : d.width;
  const height =
    grip === "w"
      ? d.height
      : Math.min(
          1000,
          Math.max(
            40,
            d.height +
              (grip.includes("n") ? -20 : 20) * Math.round(delta.y / 10),
          ),
          Math.max(d.height, 2 * at.y),
        );
  return { ...d, width, height };
}
