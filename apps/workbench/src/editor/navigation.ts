import {
  activePage,
  closePage,
  placePage,
  type PagePlacement,
  navigatePage,
  otherPage,
  pairPages,
  simulationPath,
  restorePages,
  renamedPages,
  type CircuitPages,
} from "./circuitPages";
import { resolvePath, standalone, type CircuitPath } from "./circuitPath";
import { command } from "../shared/transport";
import type { Document, Point } from "../shared/types";
import type { Stores } from "../app/createWorkbench";
import type { View } from "../app/view";
import { mouseIndex } from "../peripherals/mouse";
import type { EditorActions } from "./actions";

/**
 * Moving between documents, circuits, simulation instances and objects,
 * including the circuit changes that move the view. Every navigation bumps
 * the editor's navigation counter, so results requested before it are dropped.
 * The run follows the instance shown (`simulation/actions.ts`, `follow`).
 */
export function createNavigation(stores: Stores, editing: EditorActions) {
  const { documents, editor, notices, shell, simulation } = stores;
  const onError = (error: unknown) => notices.getState().onError(error);

  const showPages = (view: View, pages: CircuitPages) => {
    if (!view.doc || documents.getState().active !== view.doc.id) return;
    stores.files.getState().showCircuit(pages.focus);
    const same = activePage(editor.getState().pages) === activePage(pages);
    if (!same) editor.getState().navigation.next();
    editor.getState().setCircuitSearch("");
    shell.getState().closeDrawers();
    if (same) editor.setState({ pages });
    else {
      editor.getState().setPages(pages);
      editing.select(view, []);
    }
  };

  const showPath = (view: View, path: CircuitPath) =>
    showPages(view, navigatePage(editor.getState().pages, path));

  const pair = (view: View, pages: CircuitPages) => {
    const { run } = simulation.getState();
    if (!view.doc) return;
    const root =
      run &&
      run.documentId === view.doc.id &&
      run.revision === view.doc.revision
        ? run.rootCircuit
        : undefined;
    const paired = pairPages(view.doc, pages, root);
    // Keep a live sheet active while the other pane waits for the user
    // to disambiguate two occurrences of the same definition.
    if (
      root &&
      paired.right &&
      !simulationPath(view.doc, root, activePage(paired))
    ) {
      const opposite = paired.focus === "left" ? "right" : "left";
      if (simulationPath(view.doc, root, paired[opposite]!.shown))
        return showPages(view, { ...paired, focus: opposite });
    }
    showPages(view, paired);
  };
  const circuitPath = (view: View, name: string) => {
    const { pages } = editor.getState();
    const { run } = simulation.getState();
    // The list names a definition. Prefer a visible occurrence over a
    // hidden tab when several instances share that name.
    const existing = [
      activePage(pages),
      otherPage(pages),
      ...pages.left.tabs,
      ...(pages.right?.tabs ?? []),
    ].find((t) => t?.circuitName === name);
    if (existing) return existing;
    const path = standalone(name);
    if (!view.doc) return path;
    const root =
      run &&
      run.documentId === view.doc.id &&
      run.revision === view.doc.revision
        ? run.rootCircuit
        : view.doc.main;
    return simulationPath(view.doc, root, path) ?? path;
  };
  const browseCircuit = (view: View, name: string, beside = false) => {
    const path = circuitPath(view, name);
    if (beside) openBeside(view, path);
    else showPath(view, path);
  };
  const placeCircuit = (
    view: View,
    path: CircuitPath,
    placement: PagePlacement,
  ) => {
    pair(view, placePage(editor.getState().pages, path, placement));
  };
  const openBeside = (view: View, path: CircuitPath) => {
    const { pages } = editor.getState();
    placeCircuit(view, path, {
      side: pages.focus === "left" ? "right" : "left",
    });
  };
  const closeCurrentPage = (view: View) => {
    const { pages } = editor.getState();
    const next = closePage(pages, activePage(pages));
    if (next === pages) return false;
    showPages(view, next);
    return true;
  };

  const switchCircuit = (view: View, name: string) =>
    showPath(view, circuitPath(view, name));

  /** The circuit hierarchy exists even before the run supplies a frame. */
  const enterCircuit = (
    view: View,
    name: string,
    id: string,
    beside = false,
  ) => {
    const { doc, circuit, root } = view;
    if (!doc || !circuit || !root) return;
    const path = resolvePath(doc, root, [...view.instance, id]);
    if (
      path.circuitName === name &&
      path.ancestors.length === view.instance.length + 1
    )
      (beside ? openBeside : showPath)(view, path);
    else onError("此实例已变化，无法进入。请重新选择。");
  };
  const leaveInstance = (view: View, level = view.ancestors.length - 1) => {
    const parent = view.ancestors[level];
    if (parent)
      showPath(view, {
        circuitName: parent.circuit,
        ancestors: view.ancestors.slice(0, level),
      });
  };

  /** Shows an object of the view's document: selected, revealed on the
   * canvas and in the inspector. */
  const focusObject = (
    view: View,
    name: string,
    id: string,
    location?: { path: CircuitPath; point: Point | null },
  ) => {
    const { doc } = view;
    if (!doc || documents.getState().active !== doc.id) return;
    const parts = doc.circuits.find((c) => c.name === name)?.components;
    if (parts) id = mouseIndex(doc, parts).byId.get(id)?.x.id ?? id;
    showPath(view, location?.path ?? circuitPath(view, name));
    editor
      .getState()
      .setSelected({ scope: `${doc.id}:${doc.revision}:${name}`, ids: [id] });
    editor.getState().setFocusTarget({
      documentId: doc.id,
      revision: doc.revision,
      circuit: name,
      id,
      point: location?.point ?? undefined,
      token: Date.now(),
    });
    if (!shell.getState().narrow) shell.getState().revealInspector();
  };

  /** Shows the last valid path of an open document. */
  const activateDocument = (view: View, d: Document) => {
    notices.getState().clearFileError("open");
    stores.files.getState().showCircuit();
    shell.getState().closeDrawers();
    // Returning from a material tab must not reset the selected subcircuit.
    if (view.doc?.id === d.id) return;
    documents.getState().setActive(d.id);
    void command({ op: "activate", id: d.id }).catch(onError);
  };

  /** Shows what the run shows, in its document. */
  const returnToSimulation = (view: View) => {
    const { run, frame } = simulation.getState();
    const runDoc =
      run &&
      documents
        .getState()
        .docs.find(
          (item) =>
            item.id === run.documentId && item.revision === run.revision,
        );
    if (!run || !runDoc) return;
    documents.getState().setActive(runDoc.id);
    showPath(
      { ...view, doc: runDoc },
      resolvePath(
        runDoc,
        frame?.rootCircuit ?? run.rootCircuit,
        frame?.instancePath ?? [],
      ),
    );
    void command({ op: "activate", id: runDoc.id }).catch(onError);
  };

  /** Adds a circuit to the view's document and shows it. */
  const addCircuit = async (view: View, name: string) => {
    const { navigation } = editor.getState();
    const origin = navigation.current;
    await editing.edit(view, { kind: "addCircuit", name });
    if (origin === navigation.current) switchCircuit(view, name);
  };

  /** Renames the shown circuit and keeps showing it. */
  const renameCircuit = async (view: View, name: string) => {
    const { navigation, pages } = editor.getState();
    const origin = navigation.current;
    await editing.edit(view, { kind: "renameCircuit", name });
    if (origin !== navigation.current) return;
    const changed = documents
      .getState()
      .docs.find((doc) => doc.id === view.doc?.id);
    if (!changed) return;
    if (!view.circuit || !changed.circuits.some((c) => c.name === name)) return;
    // A host broadcast can beat the edit receipt and temporarily drop
    // the old name. Restore the original layout only for this navigation.
    if (editor.getState().circuitName !== name)
      showPages(
        view,
        restorePages(changed, renamedPages(pages, view.circuit.name, name)),
      );
  };

  /** Asks to delete the shown circuit, then shows another circuit. */
  const requestDeleteCircuit = (view: View) => {
    const { doc, circuit } = view;
    if (!doc || !circuit) return;
    notices.getState().setDecision({
      title: `删除电路 ${circuit.name}？`,
      message: "删除后可以撤销。",
      actions: [
        {
          label: "删除",
          // Applying the revision already restores the other tabs. A second
          // navigation here could replace a surviving page with the first sheet.
          run: () => editing.edit(view, { kind: "deleteCircuit" }),
        },
      ],
    });
  };

  return {
    showPages,
    browseCircuit,
    circuitPath,
    placeCircuit,
    openBeside,
    closeCurrentPage,
    switchCircuit,
    enterCircuit,
    leaveInstance,
    focusObject,
    activateDocument,
    returnToSimulation,
    addCircuit,
    renameCircuit,
    requestDeleteCircuit,
  };
}
export type Navigation = ReturnType<typeof createNavigation>;
