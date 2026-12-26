import { invoke } from "@tauri-apps/api/core";
import { listenForLocations } from "../editor/location";
import { desktop } from "../shared/transport";
import { persistLayout } from "../shell/store";
import type { Workbench } from "./createWorkbench";
import { handleShortcuts } from "./keyboard";
import { guardUnload, routeEvents, resetReview } from "./router";

/** Starts everything that outlives a single render. App calls this from an
 * effect, after child effects have run, so the host sees the same request
 * order as before the split: the update check that a child starts, then the
 * workspace snapshot, then the event subscription. */
export function startWorkbench({ stores, actions }: Workbench): () => void {
  const stops = [
    persistLayout(stores.shell),
    resetReview(stores),
    actions.workspace.watchSource(),
  ];
  void actions.workspace.refreshRecentProjects();
  const initialVisit = stores.files.getState().visit.current;
  void stores.documents
    .getState()
    .refreshWorkspace(true)
    .then(async () => {
      if (!desktop()) return;
      const path = await invoke<string | null>("take_initial_circuit");
      if (path && stores.files.getState().visit.current === initialVisit)
        await actions.workspace.openDocument(path);
    })
    .catch(stores.notices.getState().onError);
  stops.push(
    actions.editor.watchCatalog(),
    actions.editor.watchSymbols(),
    routeEvents(stores, actions),
    actions.simulation.start(),
    listenForLocations(stores),
    handleShortcuts(stores, actions),
    guardUnload(stores),
  );
  return () => {
    for (const stop of stops.reverse()) stop();
  };
}
