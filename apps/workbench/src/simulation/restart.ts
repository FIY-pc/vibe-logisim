import type { Stores } from "../app/createWorkbench";
import { currentView } from "../app/view";
import {
  activePage,
  otherPage,
  pageKey,
  rootOf,
  simulationPath,
  type CircuitPage,
} from "../editor/circuitPages";
import { ofView, samePath } from "./store";

/** A confirmation refers to the drawings visible now. A displaced launch
 * circuit and a sheet covered by a reader aren't additional participants. */
export function restartPlan(stores: Stores, page: CircuitPage) {
  const { documents, editor, files, simulation } = stores;
  const view = currentView(stores);
  const { doc } = view;
  const { run, unavailableRoots } = simulation.getState();
  const { pages, navigation } = editor.getState();
  const generation = navigation.current;
  const visiblePeer = () =>
    files.getState().readerMode === "pane"
      ? undefined
      : otherPage(editor.getState().pages);
  const primary = activePage(pages);
  const peer = visiblePeer();
  const visible = peer ? [primary, peer] : [primary];
  if (
    !doc ||
    !run ||
    !ofView({ run }, view) ||
    !visible.includes(page) ||
    !unavailableRoots.has(rootOf(page))
  )
    return;
  const opening = documents.getState().opening(doc.id);
  const circuit = visible.some((p) => rootOf(p) === run.rootCircuit)
    ? run.rootCircuit
    : rootOf(primary);
  if (
    !opening ||
    visible.some((p) => {
      const path = simulationPath(doc, circuit, p);
      return !path || pageKey(path) !== pageKey(p);
    })
  )
    return;
  const current = () => {
    const active = currentView(stores);
    return (
      documents.getState().opening(doc.id) === opening &&
      active.doc?.id === doc.id &&
      active.doc.revision === doc.revision &&
      active.doc.path === doc.path &&
      navigation.current === generation &&
      activePage(editor.getState().pages) === primary &&
      visiblePeer() === peer
    );
  };
  const joined = () => {
    if (!peer) return true;
    const { mirror, run } = simulation.getState();
    return (
      !!mirror &&
      (mirror.rootCircuit ?? run?.rootCircuit) === rootOf(peer) &&
      mirror.circuit === peer.circuitName &&
      samePath(
        mirror.instancePath,
        peer.ancestors.map((a) => a.id),
      )
    );
  };
  const names = visible.map((p) => `「${p.circuitName}」`).join("和");
  return { doc, view, run, circuit, peer, current, joined, names };
}

export type RestartPlan = NonNullable<ReturnType<typeof restartPlan>>;
