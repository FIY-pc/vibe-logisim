import type { FocusEvent, FormEvent, KeyboardEvent } from "react";
import { eventBinding } from "./shortcuts";
import { desktop } from "./transport";

type Field = HTMLInputElement | HTMLTextAreaElement;
const sessions = new WeakMap<
  Field,
  { initial: string; latest: string; canUndo: boolean; undone: number }
>();

// Browser history can continue in another field once the last local edit
// has been undone. Keep the engine's edit groups and selection, but stop at
// the start of this field's focus session.
export const fieldHistory = {
  onFocusCapture({ currentTarget: field }: FocusEvent<Field>) {
    sessions.set(field, {
      initial: field.value,
      latest: field.value,
      canUndo: false,
      undone: 0,
    });
  },
  onInputCapture({ currentTarget: field, nativeEvent }: FormEvent<Field>) {
    const session = sessions.get(field);
    if (!session) return;
    session.latest = field.value;
    const type = (nativeEvent as InputEvent).inputType;
    // Deleting a draft back to its initial value is itself an edit. Only
    // undoing to that value should close the current undo group.
    if (type === "historyUndo") {
      session.undone++;
      session.canUndo = field.value !== session.initial;
    } else {
      session.canUndo ||= field.value !== session.initial;
      session.undone =
        type === "historyRedo" ? Math.max(0, session.undone - 1) : 0;
    }
  },
  onKeyDownCapture(event: KeyboardEvent<Field>) {
    if (event.defaultPrevented || !(event.ctrlKey || event.metaKey)) return;
    const binding = eventBinding(event.nativeEvent);
    const redo = binding === "Mod+Y" || binding === "Mod+Shift+Z";
    if (!redo && binding !== "Mod+Z") return;
    const field = event.currentTarget;
    const session = sessions.get(field);
    if (
      !session ||
      field.readOnly ||
      field.value !== session.latest ||
      (redo ? !session.undone : !session.canUndo)
    ) {
      event.preventDefault();
      return;
    }
    // WebKitGTK records text history but does not bind Ctrl+Z/Y to it in
    // our desktop window. Other platforms keep their normal key handling.
    if (!desktop() || !navigator.platform.startsWith("Linux")) return;
    event.preventDefault();
    // A stale top entry can point at another input even when this field has
    // changed (for example after a programmatic value update).
    const doc = field.ownerDocument;
    function guard(input: Event) {
      if (input.target !== field) input.preventDefault();
    }
    doc.addEventListener("beforeinput", guard, true);
    try {
      doc.execCommand(redo ? "redo" : "undo");
    } finally {
      doc.removeEventListener("beforeinput", guard, true);
    }
  },
};
