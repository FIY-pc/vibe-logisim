import { workbench } from "../shared/transport";
import { subscribeEvents } from "../shared/events";
import type { Actions, Stores } from "./createWorkbench";
import { readingOnly } from "../workspace/filesStore";
import { reaction } from "./reaction";
import { currentView } from "./view";
import { retainedSelection } from "../editor/selection";

/** Applies host events: simulation frames, resynchronization after a
 * (re)connection, connection failures and warnings about changes that took
 * effect while something around them failed. Returns the stop. */
export function routeEvents(
  { documents, notices, editor }: Stores,
  { simulation }: Actions,
): () => void {
  // The first resync only confirms the subscription; the workbench read the
  // workspace when it started. Any later one follows a reconnection or missed
  // events, so the documents may have changed meanwhile. The run needs
  // nothing: every subscription starts with its whole state.
  let synced = false;
  return subscribeEvents((event) => {
    if (event.topic === "simulation")
      simulation.onEvent(event.data, workbench.latestFrame());
    if (event.topic === "resync") {
      notices
        .getState()
        .setError((previous) =>
          previous === "连接中断，正在重新连接…" ? "" : previous,
        );
      if (synced)
        void documents
          .getState()
          .refreshWorkspace()
          .catch(notices.getState().onError);
      synced = true;
    }
    // A document changed: an AI edit, an undo, a reload from disk, or any
    // other request that changed one of the open documents.
    if (event.topic === "change") {
      const { id, base, revision } = event.data;
      const selected = editor.getState().selected;
      const before = currentView({ documents, editor });
      documents.getState().applyChange(event.data);
      if (
        before.doc?.id === id &&
        before.doc.revision === base &&
        base !== revision &&
        selected === editor.getState().selected &&
        selected.ids.length
      ) {
        const after = currentView({ documents, editor });
        if (after.doc?.revision === revision) {
          const kept = retainedSelection(before, after, selected);
          if (kept) editor.getState().setSelected(kept);
        }
      }
    }
    // An open document's file changed, could not be loaded, or is gone.
    if (event.topic === "source")
      documents.getState().setSourceStatus(event.data.id, event.data.status);
    // Documents were opened or closed outside this window's commands.
    if (event.topic === "workspace")
      void documents
        .getState()
        .setWorkspace(event.data)
        .catch(notices.getState().onError);
    if (event.topic === "warning")
      notices.getState().warn(`host:${event.data.message}`, event.data.message);
    if (event.topic === "connection") notices.getState().onError(event.data);
  });
}

/** Closing the last circuit must never open chat on behalf of the user. */
export function resetReview({ documents, shell, files, conversation }: Stores) {
  const activeId = () => {
    const { docs, active } = documents.getState();
    return docs.find((d) => d.id === active)?.id;
  };
  return reaction(
    [documents, files],
    () =>
      [
        activeId(),
        files.getState().folder?.id,
        readingOnly(files.getState()),
        ...documents.getState().docs.map((doc) => doc.id),
      ] as const,
    ([id, folder, reading, ...ids]) => {
      const { quotations, projections, initialDrafts, pruneWorkspace } =
        conversation.getState();
      if (quotations.length || projections.length || initialDrafts.size)
        pruneWorkspace(folder, ids);
      const { right, visible, drawer, panelRequest } = shell.getState();
      if (
        id &&
        !reading &&
        (right !== "peripherals" || panelRequest?.documentId === id)
      )
        return;
      if ((!folder && !id) || right !== "chat")
        shell.setState({
          right: "chat",
          panelRequest: undefined,
          panelClock: undefined,
          visible: { ...visible, review: false },
          drawer: drawer === "review" ? null : drawer,
        });
    },
  );
}

/** Asks before the page unloads while a host operation awaits acknowledgement.
 * Returns the stop. */
export function guardUnload({ shell }: Stores) {
  const listener = (e: BeforeUnloadEvent) => {
    // Acknowledged drafts are already checkpointed by Rust. Only warn while an
    // operation is still waiting for acknowledgement, rather than on every reload.
    if (shell.getState().pending) {
      e.preventDefault();
      e.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", listener);
  return () => window.removeEventListener("beforeunload", listener);
}
