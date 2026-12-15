import { transferBindings } from "../peripherals/binding";
import type { Edit } from "../shared/types";
import type { AutoSaveMode } from "../generated/AutoSaveMode";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ProjectFolder } from "./Files";
import type { SourceStatus } from "../generated/SourceStatus";
import type { DocumentChange } from "../generated/DocumentChange";
import type { DocumentSummary } from "../generated/DocumentSummary";
import { applyDocumentChange } from "../shared/document-change";
import { command } from "../shared/transport";
import type { Document } from "../shared/types";
import {
  activePage,
  onePage,
  pageFields,
  renamedPages,
  restorePages,
  type CircuitPages,
} from "../editor/circuitPages";
import type { EditorState } from "../editor/store";
import { recordWidthErrors } from "../editor/symbols";
import type { FilesState } from "./filesStore";
import type { NoticesState } from "../shared/notices";
import type { Update } from "../shared/setter";

/** Notes the host attaches to a document returned by a mutation. */
type DocumentResult = Document & {
  historyWarning?: string;
  referenceWarning?: string;
  saveError?: string;
};

export type CompatibilityIssue = "missing" | "incomplete" | "unavailable";

export interface DocumentsState {
  autoSaveMode: AutoSaveMode;
  compatibilityIssue?: CompatibilityIssue;
  setAutoSaveMode(mode: AutoSaveMode): Promise<void>;
  /** The open documents. Written synchronously, so continuations read the latest list. */
  docs: Document[];
  /** Identity for this opening only. File-backed document ids can be reused. */
  opening(id: string): symbol | undefined;
  /** The active document's id. */
  active: string | null;
  /** The last failed automatic save per document, kept while it stays dirty. */
  saveFailures: Record<string, string>;
  /** What the host last said about each document's file, by document id. */
  sourceStatuses: Record<string, SourceStatus>;
  /** Replaces the documents; shows their history and reference warnings once
   * each, and drops an error about a revision no document is at anymore. */
  setDocs(docs: Update<Document[]>): void;
  setActive(id: string | null): void;
  /** Makes workspace snapshots requested before now stale. */
  invalidate(): void;
  /** Reads the host's workspace. A snapshot taken before a newer local change is
   * read again, so it never replaces newer documents. */
  refreshWorkspace(includeFolder?: boolean): Promise<void>;
  /** Takes a document returned by a mutation. When a later change already
   * replaced the base revision, the workspace is read again instead. */
  mergeDocument(document: Document, expectedBaseRevision?: string): void;
  /** Takes a document change (the window's own edit, undo or redo, or one
   * the host broadcast), with the width conflicts of the circuits it changed.
   * When the document is not at the change's base revision, that one document
   * is read again instead and replaced where it is. */
  applyChange(
    change: DocumentChange,
    gesture?: { circuit: string; edit: Edit },
  ): void;
  /** Reads one document again and replaces it where it is, for a view the
   * host said is behind; an older read's answer is dropped. */
  reread(id: string): void;
  /** Adds or replaces a document and activates it. */
  update(document: Document): void;
  /** Takes the documents the host opened or closed outside a command of this
   * window: adds, removes and reads the open one, without reading the rest. */
  setWorkspace(change: {
    documents: DocumentSummary[];
    active: string | null;
  }): Promise<void>;
  setSourceStatus(id: string, status: SourceStatus): void;
  /** Asks the host about the active document's file now. */
  recheck(): Promise<void>;
}

/** The host's last word on `doc`'s file. */
export const sourceStatusOf = (
  { sourceStatuses }: Pick<DocumentsState, "sourceStatuses">,
  doc: Document | null,
) => (doc ? sourceStatuses[doc.id] : undefined);

/** A source can be missing or obsolete even when the last saved bytes
 * equal the working copy. Retain the tab until its owner decides. */
export function requiresCopy(
  state: Pick<DocumentsState, "sourceStatuses">,
  doc: Document | null,
) {
  const status = sourceStatusOf(state, doc);
  return (
    !!doc?.path &&
    !!status &&
    status.state !== "unchanged" &&
    status.state !== "untitled"
  );
}

export function createDocumentsStore({
  notices,
  editor,
  files,
}: {
  notices: StoreApi<NoticesState>;
  editor: StoreApi<EditorState>;
  files: StoreApi<FilesState>;
}) {
  // Bumped by every local change to the workspace view.
  let epoch = 0;
  // The newest read of each document; an older read's answer is dropped.
  const reads = new Map<string, number>();
  let readCount = 0;
  // This is window state, not a file edit. Closing a document forgets it,
  // even if reopening the same file gives it the same id.
  const locations = new Map<string, CircuitPages>();
  // Undo/redo returns revisions, not names. Follow an exact rename in
  // both directions without guessing identity from similar sheets.
  const renames = new Map<string, Map<string, [string, string]>>();
  const tools = new Map<string, EditorState["tool"]>();
  const openings = new Map<string, symbol>();
  const recover = (doc: Document, saved: CircuitPages) => {
    const pages = restorePages(doc, saved);
    const path = activePage(pages);
    if (path !== activePage(saved) && activePage(saved).ancestors.length)
      notices
        .getState()
        .setNotice(`原实例路径已变化，已回到「${path.circuitName}」。`);
    return pages;
  };
  return createStore<DocumentsState>()((set, get) => ({
    docs: [],
    opening(id) {
      if (!get().docs.some((doc) => doc.id === id)) return;
      if (!openings.has(id)) openings.set(id, Symbol());
      return openings.get(id);
    },
    active: null,
    autoSaveMode: "project",
    setAutoSaveMode: async (mode) => {
      const applied = await command<AutoSaveMode>({ op: "setAutoSave", mode });
      ++epoch;
      set({ autoSaveMode: applied });
    },
    saveFailures: {},
    sourceStatuses: {},
    setDocs: (value) => {
      epoch++;
      const next = typeof value === "function" ? value(get().docs) : value;
      const byId = new Map(next.map((doc) => [doc.id, doc]));
      for (const previous of get().docs) {
        const doc = byId.get(previous.id);
        if (doc) transferBindings(previous, doc);
        if (!doc) {
          locations.delete(previous.id);
          renames.delete(previous.id);
          tools.delete(previous.id);
          openings.delete(previous.id);
        }
        if (
          !doc ||
          previous.revision !== doc.revision ||
          previous.path !== doc.path
        )
          reads.delete(previous.id);
      }
      set((state) => ({
        docs: next,
        sourceStatuses: Object.fromEntries(
          Object.entries(state.sourceStatuses).filter(([id]) => byId.has(id)),
        ),
        saveFailures: Object.fromEntries(
          next.flatMap((doc) => {
            const failure = (doc as DocumentResult).saveError;
            return failure
              ? [[doc.id, failure]]
              : doc.dirty && state.saveFailures[doc.id]
                ? [[doc.id, state.saveFailures[doc.id]]]
                : [];
          }),
        ),
      }));
      const doc = next.find((d) => d.id === get().active);
      if (doc) {
        const current = editor.getState().pages;
        const pages = recover(doc, current);
        if (pages !== current) editor.getState().setPages(pages);
      }
      // A failed read of a revision says nothing about the next one.
      notices.getState().dropOutdatedError(next);
      for (const doc of next) {
        const result = doc as DocumentResult;
        const message = [result.historyWarning, result.referenceWarning]
          .filter(Boolean)
          .join("；");
        if (message)
          notices
            .getState()
            .warn(
              `${doc.id}:${doc.revision}:${message}`,
              `${doc.name}：${message}`,
            );
      }
    },
    setActive: (id) => {
      epoch++;
      if (get().active !== id) {
        const { docs, active } = get();
        const { pages, navigation } = editor.getState();
        if (active && docs.some((d) => d.id === active)) {
          locations.set(active, pages);
          tools.set(active, editor.getState().tool);
        }
        const doc = docs.find((d) => d.id === id);
        notices.getState().dropOutdatedError(doc ? [doc] : []);
        notices.getState().clearFileError("open");
        const saved = doc && locations.get(doc.id);
        navigation.next();
        editor.setState({
          ...pageFields(
            doc && saved ? recover(doc, saved) : onePage(doc?.main ?? "main"),
          ),
          selected: { scope: "", ids: [] },
          focusTarget: null,
          tool: (id && tools.get(id)) || "select",
          place: null,
          search: "",
          circuitSearch: "",
          catalog: [],
        });
      }
      set({ active: id });
    },
    invalidate: () => {
      epoch++;
    },
    refreshWorkspace: async (includeFolder = false) => {
      for (;;) {
        const requested = epoch;
        const status = await command<{
          documents: Document[];
          active: string | null;
          folder: ProjectFolder | null;
          recoveryError: string | null;
          autoSaveMode?: AutoSaveMode;
          runtime?: {
            available: boolean;
            legacyAvailable?: boolean;
            compatibilityPack?: "installed" | "missing" | "incomplete";
          };
        }>({ op: "status" });
        // Status can wait on the native runtime after taking its document snapshot.
        // Never let that earlier snapshot replace a newer event or local action.
        if (requested !== epoch) continue;
        const { active } = get();
        const nextActive = status.documents.some((d) => d.id === active)
          ? active
          : status.active;
        if (status.autoSaveMode) set({ autoSaveMode: status.autoSaveMode });
        if (status.runtime)
          set({
            compatibilityIssue:
              status.runtime.available || status.runtime.legacyAvailable
                ? undefined
                : status.runtime.compatibilityPack === "installed"
                  ? "incomplete"
                  : (status.runtime.compatibilityPack ?? "unavailable"),
          });
        // The host stores views by id. A refresh should not reorder the
        // tabs under the pointer when a file was saved or renamed.
        const remaining = new Map(status.documents.map((doc) => [doc.id, doc]));
        const ordered: Document[] = [];
        for (const { id } of get().docs) {
          const doc = remaining.get(id);
          if (doc) ordered.push(doc);
          remaining.delete(id);
        }
        get().setDocs([...ordered, ...remaining.values()]);
        if (get().active !== nextActive) get().setActive(nextActive);
        if (includeFolder) files.getState().setFolder(status.folder);
        if (status.recoveryError)
          notices.getState().onError(status.recoveryError);
        return;
      }
    },
    mergeDocument: (document, expectedBaseRevision) => {
      const current = get().docs.find((item) => item.id === document.id);
      if (!current) return;
      if (
        expectedBaseRevision &&
        current.revision !== expectedBaseRevision &&
        current.revision !== document.revision
      ) {
        // A later host event may arrive before this mutation response. Hashes have no ordering.
        void get().refreshWorkspace().catch(notices.getState().onError);
        return;
      }
      get().setDocs((previous) =>
        previous.map((item) => (item.id === document.id ? document : item)),
      );
    },
    applyChange: (change, gesture) => {
      const current = get().docs.find((item) => item.id === change.id);
      if (!current) return;
      const next = applyDocumentChange(current, change);
      if (!next) {
        // This view missed a change of the document: read that one again.
        get().reread(change.id);
        return;
      }
      if (gesture) transferBindings(current, next, gesture);
      const key = JSON.stringify([change.base, change.revision]);
      if (
        gesture?.edit.kind === "renameCircuit" &&
        change.base !== change.revision
      ) {
        const history =
          renames.get(change.id) ?? new Map<string, [string, string]>();
        history.set(key, [gesture.circuit, gesture.edit.name]);
        history.set(JSON.stringify([change.revision, change.base]), [
          gesture.edit.name,
          gesture.circuit,
        ]);
        renames.set(change.id, history);
      }
      const rename = renames.get(change.id)?.get(key);
      if (rename && current.revision === change.base) {
        const saved = locations.get(current.id);
        if (current.id === get().active)
          editor
            .getState()
            .setPages(renamedPages(editor.getState().pages, ...rename));
        else if (saved)
          locations.set(current.id, renamedPages(saved, ...rename));
      }
      // The new view holds the change's circuit objects.
      recordWidthErrors(change.circuits, change.widthErrors);
      get().setDocs((previous) =>
        previous.map((item) => (item.id === change.id ? next : item)),
      );
    },
    reread: (id) => {
      const read = ++readCount;
      reads.set(id, read);
      void command<Document>({ op: "read", id })
        .then((view) => {
          if (reads.get(view.id) !== read) return;
          reads.delete(view.id);
          get().setDocs((previous) =>
            previous.map((item) => (item.id === view.id ? view : item)),
          );
        })
        .catch((error) => {
          if (reads.get(id) !== read) return;
          reads.delete(id);
          notices.getState().onError(error);
        });
    },
    update: (document) => {
      get().setDocs((old) =>
        old.some((x) => x.id === document.id)
          ? old.map((x) => (x.id === document.id ? document : x))
          : [...old, document],
      );
      get().setActive(document.id);
    },
    setWorkspace: async ({ documents: summaries, active }) => {
      const requested = ++epoch;
      const { docs } = get();
      const kept = docs.filter((doc) =>
        summaries.some((summary) => summary.id === doc.id),
      );
      const added = summaries.filter(
        (summary) => !docs.some((doc) => doc.id === summary.id),
      );
      const addedViews = await Promise.all(
        added.map((summary) =>
          command<Document>({ op: "read", id: summary.id }),
        ),
      );
      // The read may have crossed another event, a local edit, or a close.
      // Reconcile the actual workspace instead of reinstalling earlier views.
      if (epoch !== requested) return get().refreshWorkspace();
      // Documents the window already shows keep their content; a change that
      // moved one arrives as a `change` event, from the same host.
      const next = [...kept, ...addedViews];
      get().setDocs(next);
      const shown = next.some((doc) => doc.id === active)
        ? active
        : (next[0]?.id ?? null);
      if (shown !== get().active) get().setActive(shown);
    },
    setSourceStatus: (id, status) =>
      set((state) => ({
        sourceStatuses: { ...state.sourceStatuses, [id]: status },
      })),
    recheck: async () => {
      const doc = get().docs.find((item) => item.id === get().active);
      if (!doc) return;
      const opening = get().opening(doc.id);
      const publish = (status: SourceStatus) => {
        if (
          opening === get().opening(doc.id) &&
          get().docs.find((item) => item.id === doc.id)?.path === doc.path
        )
          get().setSourceStatus(doc.id, status);
      };
      try {
        publish(
          await command<SourceStatus>({ op: "sourceStatus", id: doc.id }),
        );
      } catch (error) {
        publish({ state: "unreadable", message: String(error) });
      }
    },
  }));
}
