import { isDisplay } from "../display/device";
import { cleanLayout, movedLayout, type Layout } from "./viewLayout";
import { uniqueParts, isInstrument } from "./parts";
import { mouseIndex, mousePorts } from "./mouse";
import type { Component, Document, Edit } from "../shared/types";
import { command } from "../shared/transport";
import { libraryDescriptor } from "../editor/componentLabels";

export interface Binding {
  layout?: Layout;
  display: string;
  pins: string[];
  commit: string;
  profile: string | null;
}

export interface Source {
  artwork?: string | null;
  artworkError?: string | null;
  artworkKey?: string | null;
  stamp: string | null;
  libraries: string;
  profileKey: string | null;
  profile: string | null;
}

interface Saved {
  artworkKey?: string | null;
  revision: string;
  stamp: string | null;
  libraries: string;
  profileKey: string | null;
  binding: Binding;
}

export const sourceFor = (doc: Document, summaryOnly = false) =>
  command<Source>({
    op: "peripheralSource",
    summaryOnly,
    id: doc.id,
    revision: doc.revision,
  });

export function isDevice(doc: Document, part: Component) {
  if (isDisplay(part)) return false;
  return part.library
    ? libraryDescriptor(doc, part.library)?.startsWith("file#")
    : doc.circuits.some((sheet) => sheet.name === part.name);
}

export function caption(part: Component) {
  const { x, y } = part.location;
  return (part.attributes.label || part.name) + " · (" + x + ", " + y + ")";
}

// A missing entry can be restored from disk. A null entry is a tombstone:
// this opening has lost continuity even if its previous bytes recur.
type Entries = Map<string, Saved | null>;
const records = new WeakMap<Document, Entries>();
// A portable sidecar on a new machine has no local cache. Do not treat
// a later, identical-looking replacement as the originally opened object.
const edited = new WeakSet<Document>();
const key = (doc: Document, root: string) =>
  "vibe.panel.v1." + JSON.stringify([doc.path, root]);

function store(doc: Document, root: string, entry: Saved | null) {
  let entries = records.get(doc);
  if (!entries) records.set(doc, (entries = new Map()));
  entries.set(root, entry);
  if (!doc.path || doc.dirty) return true;
  try {
    if (!entry) localStorage.setItem(key(doc, root), "null");
    else if (entry.stamp)
      localStorage.setItem(key(doc, root), JSON.stringify(entry));
    return true;
  } catch {
    return false;
  }
}

export function remember(
  doc: Document,
  root: string,
  source: Source,
  binding: Binding,
) {
  return store(doc, root, {
    revision: doc.revision,
    stamp: source.stamp,
    artworkKey: source.artworkKey,
    libraries: source.libraries,
    profileKey: source.profileKey,
    binding,
  });
}

export function recover(
  doc: Document,
  root: string,
  source: Source,
  inspectOnly = false,
): Binding | null | undefined {
  const entries = records.get(doc);
  let entry = entries?.get(root);
  if (entry === undefined && doc.path && !doc.dirty && source.stamp) {
    try {
      const raw = localStorage.getItem(key(doc, root));
      if (raw) entry = JSON.parse(raw) as Saved;
    } catch {
      return null;
    }
  }
  if (entry === undefined && source.artwork) {
    if (edited.has(doc)) return null;
    try {
      const data = JSON.parse(source.artwork);
      if (data.version !== 1 || data.revision !== doc.revision) return null;
      if (!Object.hasOwn(data.views, root)) return;
      const { items, layout } = data.views[root];
      const binding = {
        display: "",
        commit: "",
        profile: source.profile,
        pins: items,
        layout: cleanLayout(layout, items),
      };
      if (!valid(doc, root, binding)) return null;
      if (!inspectOnly) remember(doc, root, source, binding);
      return binding;
    } catch {
      return null;
    }
  }
  if (entry === undefined) return;
  if (
    !entry ||
    entry.revision !== doc.revision ||
    (source.artworkKey !== undefined &&
      (entry.artworkKey ?? null) !== source.artworkKey) ||
    entry.libraries !== source.libraries ||
    entry.profileKey !== source.profileKey ||
    (entry.stamp !== source.stamp && !(entries?.has(root) && !entry.stamp)) ||
    !valid(doc, root, entry.binding)
  ) {
    if (!inspectOnly) store(doc, root, null);
    return null;
  }
  if (!inspectOnly) store(doc, root, { ...entry, stamp: source.stamp });
  return entry.binding;
}

function valid(doc: Document, root: string, b: Binding) {
  const sheet = doc.circuits.find((c) => c.name === root);
  if (!sheet) return false;
  const parts = uniqueParts(sheet.components);
  const mice = mouseIndex(doc, sheet.components);
  return (
    b &&
    typeof b.commit === "string" &&
    (b.profile === null || typeof b.profile === "string") &&
    (!b.display || parts.some((p) => p.id === b.display && isDevice(doc, p))) &&
    Array.isArray(b.pins) &&
    b.pins.length <= 32 &&
    new Set(b.pins).size === b.pins.length &&
    b.pins.every((id) =>
      parts.some((p) => p.id === id && isInstrument(doc, p, mice.byId)),
    )
  );
}

function afterGesture(
  before: Document,
  after: Document,
  root: string,
  b: Binding,
  edit: Edit,
): Binding | null {
  const old = before.circuits.find((c) => c.name === root)?.components;
  const parts = after.circuits.find((c) => c.name === root)?.components;
  if (!old || !parts) return null;
  const mice = mouseIndex(before, old);
  const updated = mouseIndex(after, parts);
  const sameMouse = (id: string, moved?: Map<string, string>) => {
    const mouse = mice.byId.get(id);
    const target = (key: string) => moved?.get(key) ?? key;
    const current = updated.byId.get(target(id));
    if (!mouse || !current) return mouse === current;
    return mousePorts.every(
      ({ role }) => target(mouse[role].id) === current[role].id,
    );
  };
  // A wire, placement, or deletion elsewhere leaves the bound components
  // in place. Check every bound component and never follow a replacement.
  if (edit.kind !== "move") {
    const ids = [b.display, ...b.pins].filter(Boolean);
    const terminals = mice.expand(ids);
    const changes = edit.kind === "batch" ? edit.edits : [edit];
    if (
      changes.some(
        (change) =>
          !["wire", "place", "placeBuiltin", "delete", "attributes"].includes(
            change.kind,
          ) ||
          (change.kind === "delete" &&
            terminals.some((id) => change.ids.includes(id))),
      )
    )
      return null;
    return ids.every((id) => {
      const prev = old.find((p) => p.id === id),
        next = parts.find((p) => p.id === id);
      if (!prev || !next || !sameMouse(id)) return false;
      const mouse = mice.byId.get(id);
      if (JSON.stringify(prev) === JSON.stringify(next)) return true;
      // A label or colour change made to an existing native instrument
      // cannot move its terminal. Pin labels may be keyboard targets.
      const attrs = changes.filter(
        (change) => change.kind === "attributes" && change.id === id,
      );
      return (
        attrs.length > 0 &&
        isInstrument(before, prev, mice.byId) &&
        prev.library === next.library &&
        prev.name === next.name &&
        prev.location.x === next.location.x &&
        prev.location.y === next.location.y &&
        attrs.every(
          (change) =>
            change.kind === "attributes" &&
            Object.keys(change.values).every((k) =>
              mouse
                ? k === "vibeMouse" || k === "width"
                : prev.name !== "Pin" &&
                  [
                    "label",
                    "labelfont",
                    "labelloc",
                    "labelcolor",
                    "color",
                    "offcolor",
                    "active",
                    "radix",
                    "bg",
                  ].includes(k),
            ),
        )
      );
    })
      ? b
      : null;
  }
  if (old.length !== parts.length) return null;
  // Translate preserves component order. Check the precise gesture as well
  // as the unique destination. Never pair selection ids by return order.
  const ids = new Map<string, string>();
  for (const id of mice.expand([b.display, ...b.pins].filter(Boolean))) {
    const i = old.findIndex((p) => p.id === id);
    const part = old[i],
      next = parts[i];
    if (!part || !next) return null;
    const delta = edit.ids.includes(id) ? edit.delta : { x: 0, y: 0 };
    const x = part.location.x + delta.x,
      y = part.location.y + delta.y;
    if (
      next.location.x !== x ||
      next.location.y !== y ||
      next.name !== part.name ||
      next.library !== part.library ||
      JSON.stringify(next.attributes) !== JSON.stringify(part.attributes) ||
      parts.filter(
        (p) => p.location.x === x && p.location.y === y && p.name === part.name,
      ).length !== 1
    )
      return null;
    ids.set(id, next.id);
  }
  if (b.pins.some((id) => !sameMouse(id, ids))) return null;
  return {
    ...b,
    ...(b.layout ? { layout: movedLayout(b.layout, ids) } : {}),
    display: ids.get(b.display) ?? "",
    pins: b.pins.map((id) => ids.get(id)!),
  };
}

/** Carry observed edits with a proven mapping, or a save of the same design. */
export function transferBindings(
  before: Document,
  after: Document,
  gesture?: { circuit: string; edit: Edit },
  receipt = false,
) {
  if (before === after || records.has(after)) return;
  if (edited.has(before) || before.revision !== after.revision)
    edited.add(after);
  const entries = records.get(before) ?? new Map<string, Saved | null>();
  // An edit can happen before the user ever opens the panel this time.
  // An identical final document cannot prove continuous ownership.
  if (before.path && before.revision !== after.revision) {
    for (const { name } of before.circuits) {
      if (entries.has(name)) continue;
      try {
        if (localStorage.getItem(key(before, name)) !== null)
          entries.set(name, null);
      } catch {
        entries.set(name, null);
      }
    }
  }
  if (!entries.size) return;
  // Stop an older save acknowledgement from overwriting a later decision.
  records.delete(before);
  const same = before.revision === after.revision;
  const saveAs =
    before.path !== after.path &&
    !!after.path &&
    !after.dirty &&
    (same ||
      JSON.stringify(before.circuits) === JSON.stringify(after.circuits));
  const saved = receipt || saveAs || (before.dirty && !after.dirty);
  for (const [root, entry] of entries) {
    const binding =
      entry &&
      (gesture?.circuit === root
        ? afterGesture(before, after, root, entry.binding, gesture.edit)
        : (same && !gesture) || saveAs
          ? entry.binding
          : null);
    if (!entry || !binding || !valid(after, root, binding)) {
      store(after, root, null);
      continue;
    }
    const carried = {
      ...entry,
      binding,
      revision: after.revision,
      artworkKey: saveAs ? null : entry.artworkKey,
      profileKey: saveAs ? null : entry.profileKey,
      stamp: saved || after.dirty || !same ? null : entry.stamp,
    };
    store(after, root, carried);
    if (!after.dirty && after.path && !carried.stamp) {
      void sourceFor(after, true)
        .then((source) => {
          if (records.get(after)?.get(root) !== carried) return;
          store(
            after,
            root,
            entry.libraries === source.libraries &&
              carried.profileKey === source.profileKey
              ? { ...carried, stamp: source.stamp }
              : null,
          );
        })
        .catch(() => {
          if (records.get(after)?.get(root) === carried)
            store(after, root, null);
        });
    }
  }
}

export function portableArtwork(doc: Document, source?: Source) {
  if (source?.artwork)
    for (const c of doc.circuits) recover(doc, c.name, source);
  const views: Record<string, unknown> = Object.create(null);
  for (const [root, entry] of records.get(doc) ?? []) {
    const b = entry?.binding;
    if (!b?.layout || !b.pins.length || !valid(doc, root, b)) continue;
    views[root] = { items: b.pins, layout: cleanLayout(b.layout, b.pins) };
  }
  if (Object.keys(views).length)
    return JSON.stringify({ version: 1, revision: doc.revision, views });
}

// Read a saved view while the host can still verify its *original* revision.
// This is not a connection: no simulator or input permission is requested.
// For ordinary circuits keep the current lazy loading path.
export function prepareMouseEdit(doc: Document, edit: Edit) {
  if (!doc.path || doc.dirty || edited.has(doc) || records.has(doc)) return;
  const adding = (edit.kind === "batch" ? edit.edits : [edit]).some(
    (e) =>
      (e.kind === "place" || e.kind === "placeBuiltin") &&
      e.attributes.vibeMouse,
  );
  if (
    adding ||
    doc.circuits.some((c) => c.components.some((p) => p.attributes.vibeMouse))
  )
    return prepareCopy(doc);
}

export async function prepareCopy(doc: Document) {
  try {
    const source = await sourceFor(doc);
    if (source.artwork) portableArtwork(doc, source);
  } catch {
    /* An unavailable optional view must not prevent Save As. */
  }
}

export async function saveArtwork(doc: Document) {
  const artwork = portableArtwork(doc);
  if (!artwork) return;
  const entries = records.get(doc)!;
  const prior = [...entries.values()].find((entry) => entry?.binding.layout);
  if (!prior) return;
  const source = await sourceFor(doc);
  if (
    !source.stamp ||
    (prior.stamp && prior.stamp !== source.stamp) ||
    source.libraries !== prior.libraries ||
    (prior.artworkKey ?? null) !== source.artworkKey ||
    source.artworkError
  )
    throw Error("文件或元件库已改变，未覆盖作品。");
  if (source.artwork) {
    const stored = JSON.parse(source.artwork),
      outgoing = JSON.parse(artwork);
    if (
      stored.version !== 1 ||
      !stored.views ||
      Object.keys(stored.views).some(
        (root) =>
          !Object.hasOwn(outgoing.views, root) ||
          (stored.views[root]?.layout?.picture &&
            !outgoing.views[root]?.layout?.picture),
      )
    )
      throw Error("另有未确认的作品视图，请先核对各电路，或另存副本。");
  }
  const { key } = await command<{ key: string }>({
    op: "writeArtwork",
    id: doc.id,
    revision: doc.revision,
    stamp: source.stamp,
    expected: prior.artworkKey ?? null,
    artwork,
  });
  for (const [root, item] of entries) {
    if (item)
      store(doc, root, { ...item, stamp: source.stamp, artworkKey: key });
  }
  return key;
}
