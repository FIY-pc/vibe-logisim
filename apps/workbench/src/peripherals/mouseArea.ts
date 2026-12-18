import { displayDefinition, displaySymbol } from "../display/device.ts";
import type { ScreenPlacement } from "../display/screenLayout";
import type { Bounds, Component, Point } from "../shared/types";
import type { MouseGroup } from "./mouse";

export const defaultPad: Bounds = { x: -382, y: -41, width: 230, height: 172 };

export function translated(box: Bounds, by: Point): Bounds {
  return { ...box, x: box.x + by.x, y: box.y + by.y };
}

export interface MouseArea {
  bounds: Bounds;
  screen?: Component;
  /** A rectangle in the display's logical pixels. */
  region?: Bounds;
}

/** Use the same screen layout during an edit, in the circuit and when enlarged. */
export function screenArea(
  screen: Component,
  crop?: Bounds,
  placement?: ScreenPlacement,
): Required<MouseArea> {
  const definition = displayDefinition(screen)!;
  const [w, h] = definition.size;
  const area = translated(
    displaySymbol(definition, placement).screen,
    screen.location,
  );
  if (!crop)
    return {
      screen,
      region: { x: 0, y: 0, width: w, height: h },
      bounds: area,
    };
  const x = Math.min(w - 1, crop.x);
  const y = Math.min(h - 1, crop.y);
  const width = Math.min(w - x, crop.width);
  const height = Math.min(h - y, crop.height);
  return {
    screen,
    region: { x, y, width, height },
    bounds: {
      x: area.x + (x * area.width) / w,
      y: area.y + (y * area.height) / h,
      width: (width * area.width) / w,
      height: (height * area.height) / h,
    },
  };
}

/** A missing or ambiguous screen leaves the standalone pad usable. Never
 * infer a connection from two rectangles happening to overlap. */
export function mouseArea(group: MouseGroup, parts: Component[]): MouseArea {
  const { pad, attachment } = group.data;
  if (attachment) {
    const screens = parts.filter(
      (part) => displayDefinition(part)?.screenId === attachment.screenId,
    );
    if (screens.length === 1) return screenArea(screens[0], attachment);
  }
  return { bounds: translated(pad ?? defaultPad, group.x.location) };
}
