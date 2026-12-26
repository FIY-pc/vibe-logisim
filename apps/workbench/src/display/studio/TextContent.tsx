import { useRef, useState, type RefObject } from "react";
import { eventBinding, isComposing } from "../../shared/shortcuts";
import { compileText } from "./text";
import { Braces } from "lucide-react";
import { TextArea } from "../../design/ui";
import { Menu, MenuItem } from "../../shared/Menu";
import { MissingInput, type Input } from "./formula";
import { DeclareInput, type FieldContext } from "./Fields";

export function TextContent({
  value: preview,
  shape,
  field,
  inputs,
  autoFocus,
  declare,
  onChange,
  saveKey,
  onCommit,
  onCancel,
}: {
  value: string;
  shape: boolean;
  field: RefObject<HTMLTextAreaElement | null>;
  inputs: Input[];
  autoFocus: boolean;
  declare: FieldContext["declare"];
  onChange: (value: string) => void;
  saveKey?: string | null;
  onCommit: (persist?: boolean) => void;
  onCancel: () => void;
}) {
  // Keep the last complete preview on the canvas while a formula is open.
  const [unfinished, setUnfinished] = useState<{
    value: string;
    error: Error;
    report: boolean;
  }>();
  const value = unfinished?.value ?? preview;
  const error = unfinished?.error;
  function change(next: string, ports = inputs) {
    try {
      compileText(next, ports);
    } catch (e) {
      setUnfinished({
        value: next,
        error: e instanceof Error ? e : new Error(String(e)),
        report: false,
      });
      return;
    }
    setUnfinished(undefined);
    onChange(next);
  }
  function finish(persist = false) {
    if (unfinished) setUnfinished({ ...unfinished, report: true });
    else onCommit(persist);
  }
  function cancel() {
    setUnfinished(undefined);
    onCancel();
  }
  const choosing = useRef(false);
  const cancelling = useRef(false);
  function insert(name: string) {
    const el = field.current;
    if (!el) return;
    const left = value.slice(0, el.selectionStart);
    const right = value.slice(el.selectionEnd);
    const part = "{" + name + "}";
    change(left + part + right);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(
        left.length + part.length,
        left.length + part.length,
      );
    });
  }
  return (
    <div
      className="ds-text ds-formula"
      data-error={!!error}
      onKeyDownCapture={(e) => {
        // The input and its insertion button share one uncommitted value.
        // Plain printable bindings still belong to the text field.
        if (
          !saveKey ||
          e.defaultPrevented ||
          !e.currentTarget.contains(e.target as Node) ||
          ((e.target as Element).matches("input,textarea") &&
            !(e.ctrlKey || e.metaKey || e.altKey) &&
            e.key.length === 1) ||
          eventBinding(e.nativeEvent) !== saveKey
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) finish(true);
      }}
      onBlur={(e) => {
        if (
          !choosing.current &&
          !cancelling.current &&
          !e.currentTarget.contains(e.relatedTarget)
        )
          finish();
      }}
    >
      <TextArea
        aria-label="内容"
        aria-invalid={unfinished?.report ?? false}
        rows={shape ? 1 : 2}
        spellCheck={false}
        ref={field}
        autoFocus={autoFocus}
        placeholder={
          shape ? "居中文字" : "例如 计数：{" + (inputs[0]?.name ?? "Q") + "}"
        }
        value={value}
        onChange={(e) => change(e.currentTarget.value.replace(/[\r\n]+/g, " "))}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            cancelling.current = true;
            e.currentTarget.blur();
            cancelling.current = false;
            cancel();
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (error) finish();
            else e.currentTarget.blur();
          }
        }}
      />
      {inputs.length > 0 && (
        <Menu
          label="插入输入"
          title="插入输入"
          trigger={<Braces size={16} />}
          onOpenChange={(open) => {
            choosing.current = open;
          }}
        >
          {inputs.map(({ name, width }) => (
            <MenuItem
              key={name}
              shortcut={width + " 位"}
              onSelect={() => insert(name)}
            >
              {"{" + name + "}"}
            </MenuItem>
          ))}
        </Menu>
      )}
      {error instanceof MissingInput ? (
        <DeclareInput
          key={error.input}
          name={error.input}
          declare={(port) => {
            declare(port);
            change(value, [...inputs, port]);
          }}
          cancel={cancel}
          refocus={() => field.current?.focus()}
        />
      ) : error && unfinished?.report ? (
        <small role="alert">{error.message}</small>
      ) : null}
    </div>
  );
}
