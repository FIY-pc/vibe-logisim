import type { Component, Document } from "../shared/types";
import { libraryDescriptor } from "../editor/componentLabels";
import { images } from "./profile";

export type Axes = [string | null, string | null];
export interface Motion {
  offset: number;
  step: number;
}
export interface PictureDevice {
  version: 1;
  label: string;
  screenId?: string;
  image?: string;
  background?: string;
  x: Motion;
  y: Motion;
  size: number;
}
export const initialPicture: PictureDevice = {
  version: 1,
  label: "",
  x: { offset: 24, step: 18 },
  y: { offset: 24, step: 9 },
  size: 40,
};
export const displayBounds = { x: 0, y: -58, width: 186, height: 114 };
export function isPicture(p: Component) {
  const a = p.attributes;
  return (
    p.name === "DotMatrix" &&
    !!a.vibePicture &&
    a.inputtype === "row" &&
    a.matrixrows === "2"
  );
}
export function isPictureDevice(doc: Document, p: Component) {
  return isPicture(p) && libraryDescriptor(doc, p.library) === "#I/O";
}
const parsed = new WeakMap<Component, PictureDevice | null>();
export function pictureData(c: Component) {
  if (parsed.has(c)) return parsed.get(c)!;
  const valid = (n: number, max: number) =>
    Number.isInteger(n) && Math.abs(n) <= max;
  let data: PictureDevice | null = null;
  try {
    const p = JSON.parse(c.attributes.vibePicture) as PictureDevice;
    if (
      p.version === 1 &&
      (p.screenId === undefined ||
        (typeof p.screenId === "string" &&
          /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(p.screenId))) &&
      typeof p.label === "string" &&
      p.label.length <= 160 &&
      valid(p.size, 160) &&
      p.size >= 4 &&
      [p.x, p.y].every((a) => valid(a.offset, 4096) && valid(a.step, 320)) &&
      [p.image, p.background].every(
        (url) =>
          url === undefined ||
          (typeof url === "string" &&
            url.length <= 1048600 &&
            images({ 0: url })),
      )
    )
      data = p;
  } catch {
    /* Foreign or incomplete metadata must not load remote artwork. */
  }
  parsed.set(c, data);
  return data;
}
export const pictureTitle = (c: Component) =>
  isPicture(c) ? pictureData(c)?.label || "图片显示器" : undefined;
export function coordinates(p: PictureDevice, axes?: Axes) {
  const value = (a: Motion, bits?: string | null) =>
    bits == null
      ? a.offset
      : /^[01]+$/.test(bits)
        ? a.offset + Number.parseInt(bits, 2) * a.step
        : null;
  return [value(p.x, axes?.[0]), value(p.y, axes?.[1])] as const;
}
