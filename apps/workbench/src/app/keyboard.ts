import { eventBinding } from "../shared/shortcuts";
import type { Tool } from "../shared/types";
import { canRotate } from "../editor/usePlacement";
import type { RunAction } from "../simulation/actions";
import type { Actions, Stores } from "./createWorkbench";
import { currentView } from "./view";
import { readerKey } from "../workspace/reader/types";

/** Handles the workbench's keyboard shortcuts on the window, with the state
 * as of each key press. Returns the stop. */
export function handleShortcuts(stores: Stores, actions: Actions): () => void {
  const { editor, notices, settings, shell } = stores;
  const { workspace, editor: editing, simulation: simulating } = actions;
  const onError = (error: unknown) => notices.getState().onError(error);
  const listener = (e: KeyboardEvent) => {
    if (document.querySelector('dialog[open],[aria-modal="true"]')) return;
    if (e.defaultPrevented || e.isComposing || !(e.target instanceof Element))
      return;
    if (e.target.closest(".document-reader")) return;
    const key = eventBinding(e);
    if (!key) return;
    if (key === "Mod+Shift+O") {
      const { doc } = currentView(stores);
      const folder = stores.files.getState().folder;
      if (!doc && !folder) return;
      e.preventDefault();
      if (e.repeat) return;
      shell.getState().setRight("chat");
      shell.getState().setSide("review", true);
      stores.conversation
        .getState()
        .setStartRequest({ document: doc?.id, folder: folder?.id });
      return;
    }
    if (e.target.closest("[data-radix-popper-content-wrapper]")) return;
    // A reply can change the circuit while focus stays in the composer.
    // Keep typing and text undo local, even after shortcuts are rebound.
    if (
      e.target.closest('input,textarea,select,[contenteditable="true"]') &&
      !(
        (e.ctrlKey || e.metaKey) &&
        key !== "Mod+Z" &&
        key === settings.getState().bindings.save &&
        e.target.matches("textarea.composer-input")
      )
    )
      return;
    const view = currentView(stores);
    const { doc } = view;
    const shortcut = Object.entries(settings.getState().bindings).find(
      ([, binding]) => binding === key,
    )?.[0];
    const redo = key === "Mod+Shift+Z" || key === "Mod+Y";
    // A drawer makes the canvas inert, but key events from the drawer still
    // reach the window. Leave the title bar and sidebar navigation available.
    if (
      document.querySelector("#editor[inert]") &&
      (redo ||
        (shortcut &&
          !["rail", "review", "palette", "circuitSearch", "save"].includes(
            shortcut,
          )))
    ) {
      e.preventDefault();
      return;
    }
    const files = stores.files.getState();
    if (files.preview && files.editorFocus === "material") {
      if (key === "Mod+W") {
        e.preventDefault();
        files.closeReader(readerKey(files.preview));
        return;
      }
      // Circuit commands must not edit the document behind the selected material.
      if (shortcut && !["rail", "review"].includes(shortcut)) return;
      if (["Mod+Shift+S", "Mod+Shift+Z", "Mod+Y"].includes(key)) return;
    }
    if (
      e.target.closest(".display-page") &&
      shortcut &&
      ![
        "save",
        "undo",
        "clock",
        "tick",
        "step",
        "reset",
        "rail",
        "review",
      ].includes(shortcut)
    )
      return;
    if (shortcut === "duplicate") {
      if (!(e.target as HTMLElement).matches(".canvas")) return;
      e.preventDefault();
      if (!e.repeat) editor.getState().requestDuplicate();
      return;
    }
    if (shortcut) {
      e.preventDefault();
      if (["select", "wire", "poke", "pan"].includes(shortcut)) {
        editing.chooseTool(shortcut as Tool);
      } else if (shortcut === "palette") {
        if (doc) editing.browseParts();
      } else if (shortcut === "rotate") {
        const { place, placement } = editor.getState();
        if (place && placement.current && canRotate(placement.current))
          placement.current.rotate();
      } else if (shortcut === "save") workspace.save(view);
      else if (shortcut === "undo") editing.history(view, "undo");
      else if (shortcut === "logic") editing.openLogic(view);
      else if (shortcut === "find" && doc)
        editor.getState().setFind("component");
      else if (shortcut === "circuitSearch" && doc) {
        editing.browseCircuits();
      } else if (shortcut === "fit") editor.getState().requestFit();
      else if (shortcut === "grid")
        editor.getState().setShowGrid((shown) => !shown);
      else if (shortcut === "rail" && (doc || files.folder) && !e.repeat)
        shell.getState().setSide("rail", (shown) => !shown);
      else if (shortcut === "review" && (doc || files.folder))
        shell.getState().setSide("review", (shown) => !shown);
      else if (shortcut === "capture")
        void simulating.capture(view).catch(onError);
      else if (shortcut === "clock")
        void simulating.run(view, "toggle-clock").catch(onError);
      else if (shortcut === "propagation")
        void simulating.run(view, "toggle-propagation").catch(onError);
      else if (["tick", "step", "reset"].includes(shortcut))
        void simulating.run(view, shortcut as RunAction).catch(onError);
      return;
    }
    if (key === "Alt+ArrowUp" && view.instance.length) {
      e.preventDefault();
      if (!e.repeat) actions.navigation.leaveInstance(view);
      return;
    }
    if (key === "Mod+N") {
      e.preventDefault();
      void workspace.newFile();
    }
    if (key === "Mod+Shift+S") {
      e.preventDefault();
      workspace.save(view, true);
    }
    if (key === "Mod+W" && doc) {
      e.preventDefault();
      if (!actions.navigation.closeCurrentPage(view))
        workspace.requestClose(doc);
    }
    if (redo) {
      e.preventDefault();
      editing.history(view, "redo");
    }
    if (key === "Mod+,") {
      e.preventDefault();
      settings.getState().setOpen(true);
    }
    if (key === "Mod+O") {
      e.preventDefault();
      workspace.openFile();
    }
    if (e.key === "Escape") {
      editor.getState().sourceRequest.next();
      editor.getState().setPlace(null);
      editor.getState().setSource(null);
      settings.getState().setOpen(false);
    }
  };
  window.addEventListener("keydown", listener);
  return () => window.removeEventListener("keydown", listener);
}
