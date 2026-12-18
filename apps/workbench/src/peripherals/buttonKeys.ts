import { isComposing } from "../shared/shortcuts.ts";

const keyNames = new Map([
  ["ArrowLeft", "←"],
  ["ArrowRight", "→"],
  ["ArrowDown", "↓"],
  ["ArrowUp", "↑"],
  ["Space", "空格"],
]);

export function buttonKeyCode(code: unknown): code is string {
  return (
    typeof code === "string" &&
    (keyNames.has(code) || /^(?:Key[A-Z]|Digit[0-9])$/.test(code))
  );
}

export function buttonKeyName(code?: string) {
  return code ? (keyNames.get(code) ?? code.replace(/^(Key|Digit)/, "")) : "";
}

/** Callers swallow repeats of a held key without pressing it again. */
export function recordableKey(event: KeyboardEvent) {
  return (
    !isComposing(event) &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    buttonKeyCode(event.code)
  );
}
