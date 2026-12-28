import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { Stores } from "../app/createWorkbench";
import { modalSelector } from "../shared/Dialog";
import { desktop } from "../shared/transport";
import type { Bounds, Circuit } from "../shared/types";
import type { FilesState } from "../workspace/filesStore";
import { resolvePath } from "./circuitPath";
import {
  activePage,
  locatePage,
  navigatePage,
  otherPage,
  pageFields,
  rootOf,
  type CircuitPage,
  type Side,
} from "./circuitPages";
import { wireBounds } from "./geometry";
import type { EditorState } from "./store";

export interface LocationItem extends Bounds {
  kind: "component" | "wire" | "port";
  id: string;
  port?: number;
  mark?: true;
}

interface Destination {
  ticket?: string;
  id: string;
  revision: string;
  root: string;
  instance: string[];
  circuit: string;
  items: LocationItem[];
}

export interface CircuitLocation {
  page: CircuitPage;
  items: LocationItem[];
  /** Only an inspection. The interactive simulation stays on its old page. */
  preview: boolean;
  origin: Pick<EditorState, "pages" | "display" | "selected"> &
    Pick<FilesState, "editorFocus" | "readerMode">;
  restoreCamera?: () => void;
}

// The host checks the opening, libraries and native geometry. Also check
// the local drawing: a subsequent edit can beat the event to the window.
function validItem(sheet: Circuit, item: LocationItem) {
  if (!item) return false;
  const { kind, id, port, x, y, width, height } = item;
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    width < 0 ||
    height < 0
  )
    return false;
  if (kind === "wire") {
    const wire = sheet.wires.find((w) => w.id === id);
    if (!wire) return false;
    const b = wireBounds(wire);
    return x === b.x && y === b.y && width === b.width && height === b.height;
  }
  return (
    (kind === "component" ||
      (kind === "port" &&
        port !== undefined &&
        Number.isSafeInteger(port) &&
        port >= 0 &&
        width === 0 &&
        height === 0)) &&
    sheet.components.some((c) => c.id === id)
  );
}

export function showLocation(
  { documents, editor, files, shell, simulation, notices }: Stores,
  target: Destination,
  dragging: boolean,
  selectIn?: Side,
) {
  const refuse = (message: string) => {
    notices.getState().setNotice(message);
    return false;
  };
  const { docs, active } = documents.getState();
  const doc = docs.find((d) => d.id === active);
  if (!doc || doc.id !== target?.id || doc.revision !== target.revision)
    return refuse("当前文件或版本已变化，无法定位。");
  const { root, instance, circuit, items } = target;
  const sheet = doc.circuits.find((c) => c.name === circuit);
  const path = Array.isArray(instance) && resolvePath(doc, root, instance);
  if (
    !path ||
    !sheet ||
    rootOf(path) !== root ||
    path.circuitName !== circuit ||
    path.ancestors.length !== instance.length ||
    !Array.isArray(items) ||
    !items.length ||
    !items.every((item) => validItem(sheet, item))
  )
    return refuse("在这份电路里找不到原来的位置。");

  const state = editor.getState();
  const { run, pressed, pending, navigating, memory } = simulation.getState();
  if (
    dragging ||
    state.place ||
    pressed ||
    pending.length ||
    navigating ||
    memory ||
    shell.getState().pending ||
    document.querySelector(
      `${modalSelector}, [data-canvas-busy], .canvas-pointer[data-tracking], #editor[inert]`,
    )
  )
    return refuse("请先完成当前操作，再打开这个位置。");

  // Several links in one answer can be visited in either order. Esc always
  // takes the reader back to their drawing, not through those links.
  const { editorFocus, readerMode } = files.getState();
  const origin = state.location?.origin ?? {
    pages: state.pages,
    display: state.display,
    selected: state.selected,
    editorFocus,
    readerMode,
  };
  state.location?.restoreCamera?.();
  const { pages, display } = origin;
  const found = locatePage(pages, path);
  // Keep the input page active when the target is in the other pane.
  // For a third instance of the same running machine, temporarily use
  // its read-only pane, leaving the interactive one and its trace intact.
  const other = otherPage(pages);
  const beside =
    other &&
    !found &&
    run?.documentId === doc.id &&
    run.rootCircuit === root &&
    rootOf(other) === root;
  const shown = navigatePage(
    selectIn
      ? { ...pages, focus: selectIn }
      : beside
        ? { ...pages, focus: pages.focus === "left" ? "right" : "left" }
        : pages,
    path,
  );
  const page = activePage(shown);
  const next = selectIn
    ? shown
    : found && found.group.shown === page
      ? pages
      : shown.focus === pages.focus
        ? shown
        : { ...shown, focus: pages.focus };
  if (activePage(next) !== activePage(state.pages)) state.navigation.next();
  files.getState().showCircuit(shown.focus);
  editor.setState({
    ...pageFields(next),
    ...(selectIn && {
      selected: {
        scope: `${doc.id}:${doc.revision}:${circuit}`,
        ids: items.map((item) => item.id),
      },
    }),
    display: display?.viewport === page.viewport ? null : display,
    focusTarget: null,
    location: {
      origin,
      page,
      items,
      preview: activePage(next) !== activePage(pages),
    },
  });
  return true;
}

export function backFromLocation({ editor, files }: Stores) {
  const { location, navigation, pages } = editor.getState();
  if (!location) return;
  const { origin } = location;
  location.restoreCamera?.();
  if (activePage(pages) !== activePage(origin.pages)) navigation.next();
  editor.setState({
    ...pageFields(origin.pages),
    display: origin.display,
    selected: origin.selected,
    location: null,
  });
  files.setState({
    editorFocus: origin.editorFocus,
    readerMode: origin.readerMode,
  });
  // The return button and preview surface may both unmount. Restore the
  // keyboard to the drawing, without stealing focus from a newly opened field.
  if (!origin.display && origin.editorFocus !== "material") {
    requestAnimationFrame(() => {
      const next = editor.getState();
      if (
        next.pages === origin.pages &&
        !next.location &&
        document.activeElement === document.body &&
        !document.querySelector(modalSelector)
      ) {
        next.canvas.current?.focus({ preventScroll: true });
      }
    });
  }
}

/** A host event represents an explicit visit. Nothing is followed as the
 * other program reads the document, makes a picture or disconnects. */
export function listenForLocations(stores: Stores) {
  const { editor, documents, files, notices } = stores;
  const pointers = new Set<number>();
  const listeners = new window.AbortController();
  const options = { capture: true, signal: listeners.signal };
  window.addEventListener(
    "pointerdown",
    (e) => pointers.add(e.pointerId),
    options,
  );
  const up = (e: PointerEvent) => pointers.delete(e.pointerId);
  window.addEventListener("pointerup", up, options);
  window.addEventListener("pointercancel", up, options);
  window.addEventListener("blur", () => pointers.clear(), options);
  window.addEventListener(
    "keydown",
    (e) => {
      if (
        !editor.getState().location ||
        !(e.key === "Escape" || (e.altKey && e.key === "ArrowLeft")) ||
        e.defaultPrevented ||
        e.isComposing ||
        pointers.size ||
        document.querySelector(
          `${modalSelector}, [data-canvas-busy], #editor[inert]`,
        ) ||
        (e.target instanceof Element &&
          e.target.closest(
            'input,textarea,select,[contenteditable="true"],[data-radix-popper-content-wrapper]',
          ))
      )
        return;
      // Handle before the canvas's own Escape clears the user's selection.
      e.preventDefault();
      e.stopImmediatePropagation();
      backFromLocation(stores);
    },
    options,
  );

  // Once the user takes over, ordinary navigation and edits win. A later
  // undo must not resurrect a hint or redirect a subsequent Escape.
  const clear = () => {
    if (editor.getState().location) editor.setState({ location: null });
  };
  const stopEditor = editor.subscribe((next, before) => {
    if (
      next.location &&
      next.location === before.location &&
      (next.pages !== before.pages ||
        next.selected !== before.selected ||
        next.focusTarget ||
        next.place ||
        next.display !== before.display)
    )
      clear();
  });
  const stopFiles = files.subscribe((next, before) => {
    if (next.preview !== before.preview || next.editorFocus === "material")
      clear();
  });
  const stopDocs = documents.subscribe(({ docs, active }, before) => {
    if (
      editor.getState().location &&
      (active !== before.active ||
        docs.find((d) => d.id === active)?.revision !==
          before.docs.find((d) => d.id === active)?.revision)
    )
      clear();
  });
  const unlisten = desktop()
    ? listen<Destination>("circuit-location", ({ payload }) => {
        if (listeners.signal.aborted) return;
        const ok = showLocation(stores, payload, !!pointers.size);
        if (payload?.ticket)
          void invoke("location_result", { ticket: payload.ticket, ok }).catch(
            notices.getState().onError,
          );
      })
    : Promise.resolve(() => {});
  void unlisten.catch(notices.getState().onError);
  return () => {
    listeners.abort();
    stopEditor();
    stopFiles();
    stopDocs();
    void unlisten.then((off) => off()).catch(() => {});
  };
}
