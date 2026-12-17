import { useRef, useState } from "react";
import { Button, TextField } from "../../design/ui";
import {
  compile,
  MissingInput,
  UnavailableInput,
  type Input,
  type Scalar,
} from "./formula";
import {
  reason,
  type DisplayDefinition,
  type DisplayValues,
} from "./definition";

export interface FieldContext {
  definition: DisplayDefinition;
  values: DisplayValues;
  layerHidden?: boolean;
  declare: (input: Input) => void;
}
export function FormulaField({
  label,
  value,
  set,
  definition,
  values,
  layerHidden,
  declare,
}: FieldContext & {
  label: string;
  value: Scalar;
  set: (v: Scalar) => void;
}) {
  const [draft, edit] = useState<string | null>(null);
  const cancel = useRef(false);
  const fieldRef = useRef<HTMLInputElement>(null);
  const [active, focus] = useState(false);
  const text = draft ?? String(value);
  const source = text.trim();
  const literal = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(source);
  let missing = "",
    error = "",
    info = "";
  let result: string | undefined;
  const operands: string[] = [];
  try {
    const f = compile(source, definition.inputs);
    try {
      result = String(f.evaluate(values));
    } catch (e) {
      if (!(e instanceof UnavailableInput)) info = reason(e);
    }
    if (active && result !== undefined) {
      // Inspect the actual operands on demand, including just the bits used.
      const terms = new Set(f.refs.map((r) => source.slice(r.start, r.end)));
      for (const term of terms) {
        if (term === source) continue;
        try {
          operands.push(
            term + " = " + compile(term, definition.inputs).evaluate(values),
          );
        } catch {
          // A conditional expression can skip a branch without a sample.
        }
      }
    }
  } catch (e) {
    if (e instanceof MissingInput) missing = e.input;
    error = reason(e);
  }
  return (
    <div
      className="ds-formula"
      data-error={!!error}
      data-expression={(!literal && !!source) || undefined}
    >
      <TextField.Root
        ref={fieldRef}
        aria-label={label}
        value={text}
        title={typeof value === "string" ? value : "数值或公式"}
        placeholder={
          definition.inputs[0]?.name
            ? definition.inputs[0].name + " * 2"
            : "D[0] * 12"
        }
        variant="surface"
        aria-invalid={!!error}
        onChange={(e) => edit(e.target.value)}
        onFocus={() => focus(true)}
        onBlur={() => {
          focus(false);
          if (cancel.current) {
            cancel.current = false;
            return;
          }
          if (error) return;
          edit(null);
          if (draft !== null && source !== String(value))
            set(literal ? Number(source) : source);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape") {
            e.stopPropagation();
            cancel.current = true;
            edit(null);
            focus(false);
            e.currentTarget.blur();
          }
          if (e.key === "Enter") {
            e.preventDefault();
            if (!error) e.currentTarget.blur();
          }
        }}
      >
        <TextField.Slot>{label}</TextField.Slot>
        {(!layerHidden || active) && !literal && result !== undefined && (
          <TextField.Slot>
            <output className="ds-result" title={operands.join("\n") || result}>
              = {result}
            </output>
          </TextField.Slot>
        )}
      </TextField.Root>
      {missing ? (
        <DeclareInput
          key={missing}
          name={missing}
          declare={declare}
          cancel={() => edit(null)}
          refocus={() => fieldRef.current?.focus()}
        />
      ) : error && !(active && !source) ? (
        <small role="alert">{error}</small>
      ) : active && info && draft !== null ? (
        <small role="status">{info}</small>
      ) : null}
    </div>
  );
}
export function DraftField({
  label,
  value,
  set,
  autoFocus,
  heading,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  autoFocus?: boolean;
  heading?: string;
}) {
  const [draft, edit] = useState<string | null>(null);
  const cancel = useRef(false);
  return (
    <TextField.Root
      aria-label={label}
      value={draft ?? value}
      autoFocus={autoFocus}
      className={heading ? "ds-name" : undefined}
      placeholder={heading}
      title={heading ? value || heading : undefined}
      onChange={(e) => edit(e.target.value)}
      onBlur={() => {
        if (cancel.current) {
          cancel.current = false;
          return;
        }
        if (draft !== null && draft !== value) set(draft);
        edit(null);
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          cancel.current = true;
          edit(null);
          e.currentTarget.blur();
        }
        if (e.key === "Enter") e.currentTarget.blur();
      }}
    >
      {!heading && <TextField.Slot>{label}</TextField.Slot>}
    </TextField.Root>
  );
}

export function DeclareInput({
  name,
  declare,
  cancel,
  refocus,
}: {
  name: string;
  declare: FieldContext["declare"];
  cancel: () => void;
  refocus: () => void;
}) {
  const [width, resize] = useState("");
  const validWidth =
    Number.isInteger(Number(width)) && Number(width) > 0 && Number(width) <= 32;
  function add() {
    if (!validWidth) return;
    declare({ name, width: Number(width) });
    refocus();
  }
  return (
    <div className="ds-row">
      <TextField.Root
        aria-label={name + " 位宽"}
        placeholder="位宽 1–32"
        inputMode="numeric"
        value={width}
        onChange={(e) => resize(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            cancel();
          }
        }}
      />
      <Button variant="soft" onClick={add} disabled={!validWidth}>
        添加 {name}
      </Button>
    </div>
  );
}
