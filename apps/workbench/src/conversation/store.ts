import { createStore } from "zustand/vanilla";
import type { Quotation } from "./references";
import { field, type Update } from "../shared/setter";

// Only links explicitly opened in this workspace. Never write a remote
// transcript or a draft to local conversation history or the circuit.
export type QueuedMessage = { id: string; text: string; editable: boolean };
export type CodexChoice = { model: string; effort: string | null };
export type Projection = {
  choice?: {
    inherited?: boolean;
    previous: CodexChoice | null;
    next: CodexChoice;
  };
  scope: string;
  link: string;
  title: string;
  active: boolean;
  draft: string;
  submitting?: boolean;
  error?: string;
  materials?: import("./quotation").Material[];
  attaching?: number;
  edit?: { id: string; original: string; text: string };
  queue?: QueuedMessage[];
  pendingChange?: string;
  queueError?: string;
};

// Draft identities stay local until the first send. Only Codex links cross
// the native boundary or enter the history reader.
export const isDraft = (item: Projection) => item.link.startsWith("draft:");
export function draftTitle(item: Projection) {
  return (
    item.draft.trim().split("\n")[0]?.slice(0, 60) ||
    item.materials?.[0]?.label ||
    ""
  );
}

export interface ConversationState {
  localScopes: Set<string>;
  // Only explicit picks, never the settings of a conversation we merely read.
  newChatChoices: Map<string, CodexChoice>;
  rememberChoice(scope: string, choice?: CodexChoice): void;
  newProjection(scope: string, text?: string): void;
  bindProjection(
    scope: string,
    draft: string,
    link: string,
    title: string,
  ): void;
  initialDrafts: Map<string, string>;
  setInitialDraft(scope: string, value: string): void;
  projections: Projection[];
  showProjection(scope: string, link?: string): void;
  updateProjection(
    scope: string,
    link: string,
    change: (item: Projection) => Partial<Projection>,
  ): void;
  /** Preserve a live turn’s file group while browsing existing history. */
  writingFolder: string | null;
  /** References queued for the conversation composer; it clears them once taken. */
  quotations: (Quotation & { documentId: string; folderId?: string })[];
  queueQuotation(quote: ConversationState["quotations"][number]): void;
  takeQuotation(id: string): void;
  pruneWorkspace(folderId: string | undefined, documents: string[]): void;
  /** A shortcut may arrive before the first bind. Consume once in its original workspace. */
  startRequest: { document?: string; folder?: string } | null;
  setStartRequest(request: ConversationState["startRequest"]): void;
  /** A dragged file is over the conversation and would become a reference. */
  referenceDrop: boolean;
  setReferenceDrop(active: Update<boolean>): void;
}

export function createConversationStore() {
  return createStore<ConversationState>()((set, get) => ({
    localScopes: new Set(),
    newChatChoices: new Map(),
    rememberChoice: (scope, choice) =>
      set(({ newChatChoices }) => {
        const next = new Map(newChatChoices);
        if (choice) next.set(scope, choice);
        else next.delete(scope);
        return { newChatChoices: next };
      }),
    newProjection: (scope, text = "") => {
      const existing = get().projections.find(
        (t) =>
          t.scope === scope &&
          isDraft(t) &&
          !t.submitting &&
          !t.attaching &&
          !t.materials?.length &&
          !t.draft.trim(),
      );
      const id = existing?.link ?? "draft:" + crypto.randomUUID();
      get().showProjection(scope, id);
      const next = get().newChatChoices.get(scope);
      get().updateProjection(scope, id, () => ({
        draft: text,
        choice: next ? { previous: null, next, inherited: true } : undefined,
        error: "",
      }));
    },
    bindProjection: (scope, draft, link, title) =>
      set(({ projections }) => ({
        projections: projections.map((t) =>
          t.scope === scope && t.link === draft ? { ...t, link, title } : t,
        ),
      })),
    initialDrafts: new Map(),
    setInitialDraft: (scope, value) =>
      set((state) => {
        const drafts = new Map(state.initialDrafts);
        if (value) drafts.set(scope, value);
        else drafts.delete(scope);
        return { initialDrafts: drafts };
      }),
    projections: [],
    showProjection: (scope, link) =>
      set(({ projections, localScopes }) => {
        const rest = projections.map((item) =>
          item.scope === scope && item.active
            ? { ...item, active: false }
            : item,
        );
        if (!link)
          return {
            projections: rest,
            localScopes: new Set(localScopes).add(scope),
          };
        const chosen = rest.find(
          (item) => item.scope === scope && item.link === link,
        );
        return {
          projections: [
            { scope, link, title: "", draft: "", ...chosen, active: true },
            ...rest.filter((item) => item !== chosen),
          ],
        };
      }),
    updateProjection: (scope, link, change) =>
      set(({ projections }) => ({
        projections: projections.map((item) =>
          item.scope === scope && item.link === link
            ? { ...item, ...change(item) }
            : item,
        ),
      })),
    writingFolder: null,
    quotations: [],
    queueQuotation: (quote) =>
      set((state) => ({ quotations: [...state.quotations, quote] })),
    takeQuotation: (id) =>
      set((state) => ({
        quotations: state.quotations.filter((item) => item.id !== id),
      })),
    pruneWorkspace: (folderId, documents) => {
      const keep = (scope: string) =>
        folderId
          ? scope === folderId
          : documents.some((id) => scope === "document:" + id);
      set((state) => ({
        localScopes: new Set([...state.localScopes].filter(keep)),
        newChatChoices: new Map(
          [...state.newChatChoices].filter(([scope]) => keep(scope)),
        ),
        initialDrafts: new Map(
          [...state.initialDrafts].filter(([scope]) => keep(scope)),
        ),
        projections: state.projections.filter((item) => keep(item.scope)),
        quotations: state.quotations.filter(
          (item) =>
            item.folderId === folderId && documents.includes(item.documentId),
        ),
      }));
    },
    startRequest: null,
    setStartRequest: field(set, "startRequest"),
    referenceDrop: false,
    setReferenceDrop: field(set, "referenceDrop"),
  }));
}
