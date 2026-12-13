import { fieldHistory } from "./fieldHistory";
import { isComposing } from "./shortcuts";
import { useEffect, useId, useRef, useState } from "react";
import { optionLabels, propertyLabels } from "../editor/componentLabels";
import type { XmlNode } from "./types";
import { Select } from "./Select";
import { TextArea, TextField } from "../design/ui";

interface Props {
  field: XmlNode;
  disabled?: boolean;
  error?: string;
  placeholder?: string;
  title?: string;
  onCommit: (value: string) => Promise<void> | void;
  onCancel?: () => void;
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
}: Props) {
  const name = field.attributes.name;
  const label = propertyLabels[name] || field.attributes.label || name;
  const committed = field.attributes.value || "";
  const [value, setValue] = useState(committed);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const live = useRef(true);
  const errorId = useId();
  useEffect(() => {
    setValue(committed);
    setError("");
  }, [committed]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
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
    "data-tip": readOnly
      ? "此属性暂不支持在这里编辑"
      : title ||
        (options.length
          ? undefined
          : multiline
            ? "Ctrl+Enter 提交 · Escape 取消"
            : "Enter 提交 · Escape 取消"),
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
        const drawer =
          e.currentTarget.closest<HTMLElement>(".workspace-drawer");
        if (drawer) drawer.focus({ preventScroll: true });
        else e.currentTarget.blur();
      }
    },
  };
  return (
    <form
      className="property-field"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      aria-busy={pending}
    >
      <label>
        <span>{label}</span>
        {options.length ? (
          <Select
            label={label}
            title={common["data-tip"]}
            disabled={common.disabled || common.readOnly}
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
        ) : multiline ? (
          <TextArea
            {...common}
            rows={5}
            placeholder={placeholder}
            spellCheck={false}
          />
        ) : (
          <TextField.Root
            {...common}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
          />
        )}
      </label>
      {problem && (
        <span id={errorId} className="property-error" role="alert">
          {problem}
        </span>
      )}
    </form>
  );
}
