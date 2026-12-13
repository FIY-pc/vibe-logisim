import { createStore } from "zustand/vanilla";
import type { Quotation } from "./references";
import { field, type Update } from "../shared/setter";

export interface ConversationState {
  /** Preserve a live turn’s file group while browsing existing history. */
  writingFolder: string | null;
  /** References queued for the conversation composer; it clears them once taken. */
  quotations: (Quotation & { documentId: string; folderId?: string })[];
  queueQuotation(quote: ConversationState["quotations"][number]): void;
  takeQuotation(id: string): void;
  pruneQuotations(folderId: string | undefined, documents: string[]): void;
  /** A shortcut may arrive before the first bind. Consume once in its original workspace. */
  startRequest: { document?: string; folder?: string } | null;
  setStartRequest(request: ConversationState["startRequest"]): void;
  /** A dragged file is over the conversation and would become a reference. */
  referenceDrop: boolean;
  setReferenceDrop(active: Update<boolean>): void;
}

export function createConversationStore() {
  return createStore<ConversationState>()((set) => ({
    writingFolder: null,
    quotations: [],
    queueQuotation: (quote) =>
      set((state) => ({ quotations: [...state.quotations, quote] })),
    takeQuotation: (id) =>
      set((state) => ({
        quotations: state.quotations.filter((item) => item.id !== id),
      })),
    pruneQuotations: (folderId, documents) =>
      set((state) => ({
        quotations: state.quotations.filter(
          (item) =>
            item.folderId === folderId && documents.includes(item.documentId),
        ),
      })),
    startRequest: null,
    setStartRequest: field(set, "startRequest"),
    referenceDrop: false,
    setReferenceDrop: field(set, "referenceDrop"),
  }));
}
