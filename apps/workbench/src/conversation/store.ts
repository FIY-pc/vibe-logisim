import { createStore } from "zustand/vanilla";
import type { Quotation } from "./references";
import { field, type Update } from "../shared/setter";

export interface ConversationState {
  /** References queued for the conversation composer; it clears them once taken. */
  quotation: Quotation | null;
  setQuotation(quotation: Update<Quotation | null>): void;
  /** A shortcut may arrive before the first bind. Consume once in its original workspace. */
  startRequest: { document?: string; folder?: string } | null;
  setStartRequest(request: ConversationState["startRequest"]): void;
  /** A dragged file is over the conversation and would become a reference. */
  referenceDrop: boolean;
  setReferenceDrop(active: Update<boolean>): void;
}

export function createConversationStore() {
  return createStore<ConversationState>()((set) => ({
    quotation: null,
    startRequest: null,
    setStartRequest: field(set, "startRequest"),
    setQuotation: field(set, "quotation"),
    referenceDrop: false,
    setReferenceDrop: field(set, "referenceDrop"),
  }));
}
