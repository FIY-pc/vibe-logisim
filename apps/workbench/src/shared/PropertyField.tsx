import { fieldHistory } from "./fieldHistory";
import { isComposing } from "./shortcuts";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { optionLabels, propertyLabels } from "../editor/componentLabels";
import type { XmlNode } from "./types";
import { Select } from "./Select";
import { Button, TextArea, TextField } from "../design/ui";

interface Props {
  field: XmlNode;
  disabled?: boolean;
  error?: string;
  placeholder?: string;
  title?: string;
  onCommit: (value: string) => Promise<void> | void;
  onCancel?: () => void;
  /** Only in a tool preview. Existing components require explicit submission. */
  previewOnBlur?: boolean;
}

function editTarget(field: HTMLElement) {
  return (
    field.closest<HTMLElement>(".workspace-drawer") ??
    field
      .closest(".workspace")
      ?.querySelector<HTMLElement>(".canvas:not([data-background])")
  );
}

function finishEditing(field: HTMLElement) {
  const target = editTarget(field);
  if (target) target.focus({ preventScroll: true });
  else field.blur();
}

/** Text commits with Enter; choices commit immediately. Escape restores the native value. */
export function PropertyField({
  field,
  disabled,
  error: externalError,
  placeholder,
  title,
  onCommit,
  onCancel,
  previewOnBlur,
}: Props) {
  const name = field.attributes.name;
  const label = propertyLabels[name] || field.attributes.label || name;
  const committed = field.attributes.value || "";
  const [value, setValue] = useState(committed);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const cancelling = useRef(false);
  const previewTarget = useRef<EventTarget | null>(null);
  const live = useRef(true);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const errorId = id + "-error";
  // A different tool option can produce a new accepted template with the
  // same native value. Don't keep showing a rejected draft beside that preview.
  const acceptedField = previewOnBlur ? field : null;
  useEffect(() => {
    setValue(committed);
    setError("");
  }, [committed, acceptedField]);
  useLayoutEffect(() => {
    live.current = true;
    const node = form.current;
    return () => {
      live.current = false;
      // A confirmed native value replaces its field. Hand off before removal
      // only if the user hasn't already moved on to a different control.
      const active = node?.ownerDocument.activeElement;
      if (active instanceof HTMLElement && node?.contains(active))
        finishEditing(active);
    };
  }, []);
  useLayoutEffect(() => {
    const node = form.current;
    const active = node?.ownerDocument.activeElement;
    if (
      externalError &&
      active === previewTarget.current &&
      active?.matches(".canvas")
    )
      node?.querySelector<HTMLElement>("input,textarea")?.focus();
  }, [externalError]);
  const readOnly = field.attributes.editable !== "true";
  const options = field.children.filter((n) => n.tag === "option");
  const multiline = name === "contents" || committed.includes("\n");
  const submit = async (next = value) => {
    if (readOnly || disabled || pendingRef.current || next === committed)
      return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      await onCommit(next);
    } catch (e) {
      if (live.current) setError(e instanceof Error ? e.message : String(e));
    } finally {
      pendingRef.current = false;
      if (live.current) setPending(false);
    }
  };
  const problem = error || externalError;
  const confirm = multiline ? "Ctrl+Enter" : "Enter";
  const common = {
    ...fieldHistory,
    "aria-label": label,
    "aria-invalid": Boolean(problem),
    "aria-describedby": problem ? errorId : undefined,
    // A disabled text field loses focus and its next Undo goes to the
    // circuit, even when native validation subsequently rejects the edit.
    disabled: readOnly,
    readOnly: Boolean(disabled || pending),
    onChange: (
      event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
    ) => {
      const next = event.target.value;
      setValue(next);
      setError("");
      if (externalError && next === committed) onCancel?.();
    },
    value,
    onBlur(event: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) {
      if (
        previewOnBlur &&
        // A heading has no relatedTarget. Leaving the window is not an edit.
        event.currentTarget.ownerDocument.hasFocus() &&
        live.current &&
        !cancelling.current
      ) {
        previewTarget.current = event.relatedTarget;
        void submit(event.currentTarget.value);
      }
    },
    "data-tip": readOnly
      ? "此属性暂不支持在这里编辑"
      : title ||
        (options.length
          ? undefined
          : previewOnBlur
            ? `${confirm} 或移出输入框更新预览 · Esc 取消`
            : `${confirm} 应用 · Esc 取消`),
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
      if (isComposing(e.nativeEvent)) return;
      if (multiline && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void submit();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (disabled || pendingRef.current) return;
        setValue(committed);
        setError("");
        onCancel?.();
        cancelling.current = true;
        finishEditing(e.currentTarget);
        cancelling.current = false;
      }
    },
  };
  return (
    <form
      ref={form}
      className={
        options.length ? "property-field" : "property-field property-text"
      }
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      aria-busy={pending}
    >
      {options.length ? (
        <label>
          <span>{label}</span>
          <Select
            label={label}
            title={common["data-tip"]}
            disabled={common.disabled || common.readOnly}
            focusAfterChange={editTarget}
            value={value}
            options={options.map((option) => ({
              value: option.attributes.value,
              label:
                optionLabels[option.attributes.label] ||
                option.attributes.label ||
                option.attributes.value,
            }))}
            onChange={(next) => {
              setValue(next);
              void submit(next);
            }}
          />
        </label>
      ) : (
        <>
          <label htmlFor={id}>{label}</label>
          {multiline ? (
            <TextArea
              id={id}
              {...common}
              rows={5}
              placeholder={placeholder}
              spellCheck={false}
            />
          ) : (
            <TextField.Root
              id={id}
              {...common}
              placeholder={placeholder}
              autoComplete="off"
              spellCheck={false}
            />
          )}
          {!readOnly && !previewOnBlur && value !== committed && (
            <Button
              type="submit"
              variant="soft"
              className="property-apply"
              aria-label={`应用${label}`}
              disabled={common.readOnly}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() =>
                form.current
                  ?.querySelector<HTMLElement>("input,textarea")
                  ?.focus()
              }
              onKeyDown={common.onKeyDown}
            >
              应用
            </Button>
          )}
        </>
      )}
      {problem && (
        <span id={errorId} className="property-error" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}
