import type { Document } from "../shared/types";
import { restorePath, standalone, type CircuitPath } from "./circuitPath";
import type { View as Camera } from "./geometry";

/** A page refers to an existing circuit, never a copy of its contents.
 * Viewports live only for the lifetime of this opening of the file. */
export interface CircuitPage extends CircuitPath {
  viewport: { current?: Camera; visible?: Camera };
}
export interface PageGroup {
  tabs: CircuitPage[];
  shown: CircuitPage;
}
export type Side = "left" | "right";
export interface CircuitPages {
  left: PageGroup;
  right?: PageGroup;
  focus: Side;
  /** Only manually adjusted views displaced by browsing, per open file. */
  recent?: CircuitPage[];
}

export function pageKey(path: CircuitPath) {
  return JSON.stringify([
    path.circuitName,
    ...path.ancestors.map((a) => [a.circuit, a.id]),
  ]);
}

export const rootOf = (path: CircuitPath) =>
  path.ancestors[0]?.circuit ?? path.circuitName;
export const activePage = (pages: CircuitPages) =>
  (pages[pages.focus] ?? pages.left).shown;
export const otherPage = (pages: CircuitPages) =>
  pages.right && (pages.focus === "left" ? pages.right : pages.left).shown;

function pageFor(path: CircuitPath): CircuitPage {
  return {
    circuitName: path.circuitName,
    ancestors: path.ancestors,
    viewport: {},
  };
}

const groupFor = (shown: CircuitPage): PageGroup => ({ tabs: [shown], shown });
export const onePage = (path: CircuitPath | string): CircuitPages => ({
  left: groupFor(pageFor(typeof path === "string" ? standalone(path) : path)),
  focus: "left",
});

export function locatePage(pages: CircuitPages, path: CircuitPath) {
  const key = pageKey(path);
  for (const side of ["left", "right"] as const) {
    const group = pages[side];
    const page = group?.tabs.find((tab) => pageKey(tab) === key);
    if (page && group) return { side, group, page };
  }
}

/** A page can be either open or remembered. Resolving a definition to a
 * concrete instance also consumes its saved camera, even if a more recent
 * manual adjustment on the definition takes precedence. */
function recall(pages: CircuitPages, path: CircuitPath) {
  const key = pageKey(path);
  const saved = pages.recent?.find((p) => pageKey(p) === key);
  return {
    shown: saved ?? pageFor(path),
    recent: pages.recent?.filter((p) => p !== saved) ?? [],
  };
}

function replaceShown(
  pages: CircuitPages,
  side: Side,
  path: CircuitPath,
  reason: "browse" | "instance" | "recover",
): CircuitPages {
  const group = pages[side]!;
  const previous = group.shown;
  const { shown: saved, recent } = recall(pages, path);
  const shown =
    reason === "instance" && previous.viewport.current
      ? { ...saved, viewport: previous.viewport }
      : saved;
  if (reason === "browse" && previous.viewport.current)
    recent.unshift(previous);
  const tabs = group.tabs.map((tab) => (tab === previous ? shown : tab));
  return { ...pages, recent: recent.slice(0, 32), [side]: { tabs, shown } };
}

/** Follow a link in place. If its exact instance is already open, reveal it
 * there instead of displacing either view or creating a duplicate. */
export function navigatePage(
  pages: CircuitPages,
  path: CircuitPath,
): CircuitPages {
  const found = locatePage(pages, path);
  if (found) {
    const { side, group, page } = found;
    if (pages.focus === side && page === group.shown) return pages;
    return { ...pages, focus: side, [side]: { ...group, shown: page } };
  }
  return replaceShown(pages, pages.focus, path, "browse");
}

function without(group: PageGroup, page: CircuitPage): PageGroup | undefined {
  const tabs = group.tabs.filter((t) => t !== page);
  if (!tabs.length) return;
  const shown =
    group.shown === page
      ? tabs[Math.min(group.tabs.indexOf(page), tabs.length - 1)]
      : group.shown;
  return { tabs, shown };
}

export function closePage(
  pages: CircuitPages,
  page: CircuitPage,
): CircuitPages {
  const found = locatePage(pages, page);
  if (!found) return pages;
  const group = without(found.group, found.page);
  if (group) return { ...pages, [found.side]: group };
  if (!pages.right) return pages;
  return {
    recent: pages.recent,
    left: found.side === "left" ? pages.right : pages.left,
    focus: "left",
  };
}

/** A strip index is the gap before removal. Canvas drops append to a
 * group. Only an explicit placement can create a tab or a second pane. */
export type PagePlacement = { side: Side; index?: number } | { split: Side };

export function placePage(
  pages: CircuitPages,
  path: CircuitPath,
  placement: PagePlacement,
): CircuitPages {
  if ("split" in placement) {
    if (pages.right) return pages;
    const split = placePage(pages, path, { side: "right" });
    return placement.split === "left" && split.right
      ? { ...split, left: split.right, right: split.left, focus: "left" }
      : split;
  }
  const { side, index } = placement;
  const found = locatePage(pages, path);
  if (found?.side === side && index === undefined)
    return navigatePage(pages, path);
  const { shown, recent } = found
    ? { shown: found.page, recent: pages.recent }
    : recall(pages, path);
  const tabs = [...(pages[side]?.tabs ?? [])];
  const old = tabs.indexOf(shown);
  let at = index ?? tabs.length;
  if (old !== -1) {
    tabs.splice(old, 1);
    if (old < at) at--;
  }
  tabs.splice(at, 0, shown);
  const target = { tabs, shown };
  if (!found || found.side === side)
    return { ...pages, recent, focus: side, [side]: target };
  const source = without(found.group, found.page);
  if (!source)
    return pages[side] ? { left: target, focus: "left", recent } : pages;
  return { ...pages, [found.side]: source, [side]: target, focus: side };
}

export function mergePages(pages: CircuitPages): CircuitPages {
  if (!pages.right) return pages;
  return {
    recent: pages.recent,
    left: {
      tabs: [...pages.left.tabs, ...pages.right.tabs],
      shown: activePage(pages),
    },
    focus: "left",
  };
}

/** Count paths through parent instances too. Stop at a per-definition
 * limit instead of expanding every occurrence in a large circuit DAG. */
export function instancesIn(
  doc: Document,
  root: string,
  name: string,
  limit: number,
): CircuitPath[] {
  return pathsFrom(doc, [root], name, limit);
}

function pathsFrom(
  doc: Document,
  roots: string[],
  name: string,
  limit: number,
): CircuitPath[] {
  if (roots.includes(name)) return [standalone(name)];
  const sheets = new Map(doc.circuits.map((c) => [c.name, c]));
  const paths = new Map<string, CircuitPath[]>();
  const queue = roots.map(standalone);
  for (const parent of queue) {
    const circuit = sheets.get(parent.circuitName);
    if (!circuit) continue;
    for (const component of circuit.components) {
      if (
        component.library ||
        !sheets.has(component.name) ||
        component.name === parent.circuitName ||
        parent.ancestors.some((step) => step.circuit === component.name)
      )
        continue;
      const found = paths.get(component.name) ?? [];
      if (found.length === limit) continue;
      const child = {
        circuitName: component.name,
        ancestors: [
          ...parent.ancestors,
          { circuit: parent.circuitName, id: component.id },
        ],
      };
      found.push(child);
      paths.set(component.name, found);
      if (component.name === name) {
        if (found.length === limit) return found;
      } else queue.push(child);
    }
  }
  return paths.get(name) ?? [];
}

export function uniqueInstance(doc: Document, root: string, name: string) {
  const paths = instancesIn(doc, root, name, 2);
  return paths.length === 1 ? paths[0] : undefined;
}

/** Prefer the machine driving the artwork. For a disconnected assembly
 * find its own top-level sheets before treating a part as a new machine.
 * Opening the part first must not create a separate copy of its state. */
export function simulationInstances(
  doc: Document,
  root: string,
  name: string,
  limit: number,
) {
  const linked = instancesIn(doc, root, name, limit);
  if (linked.length) return linked;
  const roots = new Set(doc.circuits.map((c) => c.name));
  roots.delete(root);
  for (const sheet of doc.circuits)
    for (const component of sheet.components)
      if (!component.library) roots.delete(component.name);
  return pathsFrom(doc, [...roots], name, limit);
}

// Resolving a definition is also needed on each live frame. A new document
// snapshot invalidates both unique and ambiguous paths.
const prefixes = new WeakMap<Document, Map<string, CircuitPath[]>>();

/** Retain an explicit path, prefix it for a unique occurrence, and leave a
 * disconnected graph independent. Never guess among multiple occurrences. */
export function simulationPath(
  doc: Document,
  root: string,
  path: CircuitPath,
): CircuitPath | undefined {
  const name = rootOf(path);
  if (root === name) return path;
  let cache = prefixes.get(doc);
  if (!cache) {
    cache = new Map();
    prefixes.set(doc, cache);
  }
  const key = JSON.stringify([root, name]);
  let choices = cache.get(key);
  if (!choices) {
    choices = simulationInstances(doc, root, name, 2);
    cache.set(key, choices);
  }
  if (choices.length > 1) return;
  if (!choices[0]?.ancestors.length) return path;
  return {
    circuitName: path.circuitName,
    ancestors: [...choices[0].ancestors, ...path.ancestors],
  };
}

export function chooseInstance(
  pages: CircuitPages,
  tab: CircuitPage,
  path: CircuitPath,
): CircuitPages {
  const previouslyOpen = locatePage(pages, path);
  if (previouslyOpen) return navigatePage(pages, path);
  const current = locatePage(pages, tab);
  if (!current || current.page !== current.group.shown) return pages;
  const { side } = current;
  return { ...replaceShown(pages, side, path, "instance"), focus: side };
}

/** When opening two related sheets side by side, show the actual instance
 * of the child in its parent. An explicit instance always wins. */
export function pairPages(
  doc: Document,
  pages: CircuitPages,
  runRoot?: string,
): CircuitPages {
  if (!pages.right) return pages;
  const { left, right } = pages;
  if (rootOf(left.shown) === rootOf(right.shown)) return pages;
  const primary = runRoot ?? doc.main;
  const roots = new Set([primary, rootOf(left.shown), rootOf(right.shown)]);
  for (const root of roots) {
    const resolve = (page: CircuitPage) =>
      rootOf(page) === root
        ? page
        : page.ancestors.length
          ? undefined
          : uniqueInstance(doc, root, page.circuitName);
    const a = resolve(left.shown),
      b = resolve(right.shown);
    if (!a || !b || pageKey(a) === pageKey(b)) continue;
    let linked = pages;
    if (!locatePage(pages, a))
      linked = replaceShown(linked, "left", a, "instance");
    if (!locatePage(pages, b))
      linked = replaceShown(linked, "right", b, "instance");
    return linked;
  }
  return pages;
}

/** Recheck every open path after changes, including in inactive documents.
 * If the active instance disappeared, return to the deepest valid parent. */
export function restorePages(doc: Document, pages: CircuitPages): CircuitPages {
  const active = activePage(pages);
  const resolved = restorePath(doc, active);
  let result = pages;
  const recent = pages.recent?.filter((p) => restorePath(doc, p) === p);
  if (recent?.length !== pages.recent?.length) result = { ...pages, recent };
  for (const page of [...pages.left.tabs, ...(pages.right?.tabs ?? [])]) {
    if (page !== active && restorePath(doc, page) !== page)
      result = closePage(result, page);
  }
  if (resolved !== active) {
    // Keep the affected slot, unless its valid parent already has a tab.
    result = locatePage(result, resolved)
      ? navigatePage(closePage(result, active), resolved)
      : replaceShown(result, result.focus, resolved, "recover");
  }
  // An edit can install a previously disconnected sheet into the machine.
  // Rebind every open occurrence, including inactive tabs, without discarding
  // a saved viewport or creating a second tab for an already open instance.
  for (const tab of [...result.left.tabs, ...(result.right?.tabs ?? [])]) {
    const linked = simulationPath(doc, doc.main, tab);
    if (!linked || linked === tab) continue;
    if (locatePage(result, linked)) {
      const focused = activePage(result) === tab;
      result = closePage(result, tab);
      if (focused) result = navigatePage(result, linked);
      continue;
    }
    const found = locatePage(result, tab);
    if (!found) continue;
    const { side, group } = found;
    const page = { ...tab, ...linked };
    result = {
      ...result,
      [side]: {
        tabs: group.tabs.map((t) => (t === tab ? page : t)),
        shown: group.shown === tab ? page : group.shown,
      },
    };
  }
  return result;
}

export function pageFields(pages: CircuitPages) {
  const { circuitName, ancestors } = activePage(pages);
  return { pages, circuitName, ancestors };
}

/** Keep a rename in place, including descendants of the renamed sheet.
 * Rechecking the path will still reject replaced or removed components. */
export function renamedPages(
  pages: CircuitPages,
  previous: string,
  name: string,
): CircuitPages {
  const replace = (value: string) => (value === previous ? name : value);
  const rename = (tab: CircuitPage) => ({
    ...tab,
    circuitName: replace(tab.circuitName),
    ancestors: tab.ancestors.map((link) => ({
      ...link,
      circuit: replace(link.circuit),
    })),
  });
  const update = (group: PageGroup): PageGroup => {
    const tabs = group.tabs.map(rename);
    return { tabs, shown: tabs[group.tabs.indexOf(group.shown)] };
  };
  return {
    recent: pages.recent?.map(rename),
    left: update(pages.left),
    right: pages.right && update(pages.right),
    focus: pages.focus,
  };
}
