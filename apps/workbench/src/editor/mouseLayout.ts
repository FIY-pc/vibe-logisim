import { displayDefinition, editDisplay } from "../display/device.ts";
import { clearDock, type Corner } from "../display/screenLayout.ts";
import {
  mouseBounds,
  mouseEdit,
  type MouseGroup,
} from "../peripherals/mouse.ts";
import {
  defaultPad,
  screenArea,
  translated,
  type MouseArea,
} from "../peripherals/mouseArea.ts";
import type { Bounds, Component, Edit, Point } from "../shared/types";

const clamp = (n: number, min: number, max: number) =>
  Math.max(min, Math.min(max, n));

/** Place to the left of the socket. Near the edge, keep the grip visible
 * without putting the pad in front of the output terminals. The placement
 * is saved once and does not change as the author pans or zooms. */
export function initialPad(point: Point, view: Bounds): Bounds {
  const left = Math.ceil(view.x - point.x) + 10;
  const top = Math.ceil(view.y - point.y) + 10;
  const bottom = Math.floor(view.y + view.height - point.y) - 10;
  const room = mouseBounds.x - left;
  if (room >= 100) {
    const gap = clamp(room - defaultPad.width, 14, 42);
    const width = Math.min(defaultPad.width, room - gap);
    const height = clamp(bottom - top, 32, Math.min(defaultPad.height, width));
    return {
      x: mouseBounds.x - gap - width,
      y: clamp(Math.round(45 - height / 2), top, bottom - height),
      width,
      height,
    };
  }
  const above = mouseBounds.y - 14;
  const below = mouseBounds.y + mouseBounds.height + 14;
  const up = above - top > bottom - below;
  const height = clamp(
    up ? above - top : bottom - below,
    32,
    defaultPad.height,
  );
  const width = clamp(-left, 100, defaultPad.width);
  return {
    x: Math.max(left, -width),
    y: up ? above - height : below,
    width,
    height,
  };
}

export function screenTargets(displays: Component[]) {
  const ids = new Set<string>();
  const duplicates = new Set<string>();
  for (const part of displays) {
    const id = displayDefinition(part)?.screenId;
    if (id && ids.has(id)) duplicates.add(id);
    if (id) ids.add(id);
  }
  return displays
    .slice()
    .reverse()
    .flatMap((part) => {
      const d = displayDefinition(part);
      return d && (!d.screenId || !duplicates.has(d.screenId))
        ? [screenArea(part)]
        : [];
    });
}

const inside = (p: Point, r: Bounds, margin = 0, above = margin) =>
  p.x >= r.x - margin &&
  p.x <= r.x + r.width + margin &&
  p.y >= r.y - above &&
  p.y <= r.y + r.height + margin;

function resize(
  r: Bounds,
  corner: Corner,
  d: Point,
  { limit, dock }: { limit?: Bounds; dock?: Bounds },
) {
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const fixedX = west ? r.x + r.width : r.x;
  const fixedY = north ? r.y + r.height : r.y;
  let width = clamp(
    r.width + (west ? -d.x : d.x),
    limit ? 1 : 40,
    limit ? (west ? fixedX : limit.width - fixedX) : 65535,
  );
  let height = clamp(
    r.height + (north ? -d.y : d.y),
    limit ? 1 : 32,
    limit ? (north ? fixedY : limit.height - fixedY) : 65535,
  );
  const rectangle = () => ({
    x: west ? fixedX - width : fixedX,
    y: north ? fixedY - height : fixedY,
    width,
    height,
  });
  // Unlike dragging the whole pad, growing a corner cannot shift the
  // opposite one. Stop the nearer edge as the pad reaches the connector.
  const next = rectangle();
  if (dock && clearDock(next, dock) !== next) {
    const horizontal = west
      ? fixedX - dock.x - dock.width - 10
      : dock.x - fixedX - 10;
    const vertical = north
      ? fixedY - dock.y - dock.height - 10
      : dock.y - fixedY - 10;
    if (
      horizontal >= 40 &&
      (vertical < 32 || width - horizontal <= height - vertical)
    )
      width = horizontal;
    else if (vertical >= 32) height = vertical;
    return rectangle();
  }
  return next;
}

export interface PadPreview {
  group: MouseGroup;
  area: MouseArea;
  snap?: boolean;
}

export function padDrag(
  group: MouseGroup,
  area: MouseArea,
  start: Point,
  scale: number,
  targets: MouseArea[],
  corner?: Corner,
) {
  const { bounds, screen, region } = area;
  const full = screen && screenArea(screen);
  const dock = translated(mouseBounds, group.x.location);
  const at = (delta: Point): PadPreview | undefined => {
    if (!delta.x && !delta.y) return;
    const p = { x: start.x + delta.x, y: start.y + delta.y };
    if (!corner && !screen) {
      const target = targets.find((t) => inside(p, t.bounds));
      if (target) return { group, area: target, snap: true };
    }
    let next: Bounds;
    if (screen && region && full) {
      if (corner || inside(p, full.bounds, 6 / scale, 35 / scale)) {
        const d = {
          x: Math.round((delta.x * full.region.width) / full.bounds.width),
          y: Math.round((delta.y * full.region.height) / full.bounds.height),
        };
        const crop = corner
          ? resize(region, corner, d, { limit: full.region })
          : {
              ...region,
              x: clamp(region.x + d.x, 0, full.region.width - region.width),
              y: clamp(region.y + d.y, 0, full.region.height - region.height),
            };
        return { group, area: screenArea(screen, crop) };
      }
      const { width, height } = group.data.pad ?? defaultPad;
      next = {
        x: Math.round(p.x - width / 2),
        y: Math.round(p.y - height / 2),
        width,
        height,
      };
    } else {
      const d = { x: Math.round(delta.x), y: Math.round(delta.y) };
      next = corner
        ? resize(bounds, corner, d, { dock })
        : translated(bounds, d);
    }
    return { group, area: { bounds: clearDock(next, dock) } };
  };
  return { group, corner, at };
}

function same(a: Bounds, b: Bounds) {
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

/** Preview first. Only a real drop can allocate a screen identity, and
 * both changes must undo together. */
export function padEdit({ group, area }: PadPreview): Edit | undefined {
  const { data } = group;
  const { screen, region, bounds } = area;
  if (screen && region) {
    const d = displayDefinition(screen)!;
    const screenId = d.screenId ?? crypto.randomUUID();
    if (data.attachment?.screenId === screenId && same(data.attachment, region))
      return;
    const edit = mouseEdit(group, {
      ...data,
      attachment: { screenId, ...region },
    });
    return d.screenId
      ? edit
      : {
          kind: "batch",
          edits: [editDisplay(screen, { ...d, screenId }), edit],
        };
  }
  const { x, y } = group.x.location;
  const pad = translated(bounds, { x: -x, y: -y });
  if (!data.attachment && same(data.pad ?? defaultPad, pad)) return;
  return mouseEdit(group, { ...data, attachment: undefined, pad });
}
