import type { Document } from "../shared/types";
import { restorePath, standalone, type CircuitPath } from "./circuitPath";
import type { View as Camera } from "./geometry";

/** A page refers to an existing circuit, never a copy of its contents.
 * Viewports live only for the lifetime of this opening of the file. */
export interface CircuitPage extends CircuitPath {
  viewport: { current?: Camera };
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

function locate(pages: CircuitPages, path: CircuitPath) {
  const key = pageKey(path);
  for (const side of ["left", "right"] as const) {
    const group = pages[side];
    const page = group?.tabs.find((tab) => pageKey(tab) === key);
    if (page && group) return { side, group, page };
  }
}

export function openPage(pages: CircuitPages, path: CircuitPath): CircuitPages {
  const found = locate(pages, path);
  if (found) {
    const { side, group, page } = found;
    if (pages.focus === side && page === group.shown) return pages;
    return { ...pages, focus: side, [side]: { ...group, shown: page } };
  }
  const shown = pageFor(path);
  const group = pages[pages.focus] ?? pages.left;
  return { ...pages, [pages.focus]: { tabs: [...group.tabs, shown], shown } };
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
  const found = locate(pages, page);
  if (!found) return pages;
  const group = without(found.group, found.page);
  if (group) return { ...pages, [found.side]: group };
  if (!pages.right) return pages;
  return {
    left: found.side === "left" ? pages.right : pages.left,
    focus: "left",
  };
}

export function movePage(
  pages: CircuitPages,
  path: CircuitPath,
  to: Side,
): CircuitPages {
  const found = locate(pages, path);
  if (found?.side === to) return openPage(pages, path);
  const shown = found?.page ?? pageFor(path);
  const target = pages[to];
  const next = target
    ? { tabs: [...target.tabs, shown], shown }
    : groupFor(shown);
  if (!found) return { ...pages, focus: to, [to]: next };
  const source = without(found.group, found.page);
  if (!source) return target ? { left: next, focus: "left" } : pages;
  return {
    left: to === "left" ? next : source,
    right: to === "right" ? next : source,
    focus: to,
  };
}

export function mergePages(pages: CircuitPages): CircuitPages {
  if (!pages.right) return pages;
  return {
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
  if (root === name) return [standalone(root)];
  const sheets = new Map(doc.circuits.map((c) => [c.name, c]));
  const paths = new Map<string, CircuitPath[]>();
  const queue: CircuitPath[] = [standalone(root)];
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

export function chooseInstance(
  pages: CircuitPages,
  tab: CircuitPage,
  path: CircuitPath,
): CircuitPages {
  const previouslyOpen = locate(pages, path);
  if (previouslyOpen) return openPage(pages, path);
  const current = locate(pages, tab);
  if (!current) return pages;
  const { side, group } = current;
  const shown = { ...path, viewport: tab.viewport };
  return {
    ...pages,
    focus: side,
    [side]: { tabs: group.tabs.map((t) => (t === tab ? shown : t)), shown },
  };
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
  const roots = runRoot
    ? [runRoot]
    : [...new Set([rootOf(left.shown), rootOf(right.shown), doc.main])];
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
    const linked = (group: PageGroup, path: CircuitPath): PageGroup => {
      if (path === group.shown || locate(pages, path)) return group;
      const shown = { ...path, viewport: group.shown.viewport };
      return {
        tabs: group.tabs.map((t) => (t === group.shown ? shown : t)),
        shown,
      };
    };
    return { ...pages, left: linked(left, a), right: linked(right, b) };
  }
  return pages;
}

/** Recheck every open path after changes, including in inactive documents.
 * If the active instance disappeared, return to the deepest valid parent. */
export function restorePages(doc: Document, pages: CircuitPages): CircuitPages {
  const active = activePage(pages);
  const resolved = restorePath(doc, active);
  let result = pages;
  for (const page of [...pages.left.tabs, ...(pages.right?.tabs ?? [])]) {
    if (restorePath(doc, page) === page) continue;
    if (!result.right && result.left.tabs.length === 1)
      return onePage(resolved);
    result = closePage(result, page);
  }
  return resolved === active ? result : openPage(result, resolved);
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
  const update = (group: PageGroup): PageGroup => {
    const tabs = group.tabs.map((tab) => ({
      ...tab,
      circuitName: replace(tab.circuitName),
      ancestors: tab.ancestors.map((link) => ({
        ...link,
        circuit: replace(link.circuit),
      })),
    }));
    return { tabs, shown: tabs[group.tabs.indexOf(group.shown)] };
  };
  return {
    left: update(pages.left),
    right: pages.right && update(pages.right),
    focus: pages.focus,
  };
}
