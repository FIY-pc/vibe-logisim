import { Check } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Text } from "../design/ui";

export interface AssistantChoice {
  group: string;
  selected: string | null;
  choose: (value: string) => void;
  busy: boolean;
}

/** A native radio owns the entire label, including its padding. The menu
 * has a separate target so managing a connection never selects it. */
export function AssistantChoiceRow({
  choice,
  value,
  name,
  summary,
  children,
  disabled,
  actions,
  className,
}: {
  choice: AssistantChoice;
  value: string;
  name: string;
  summary?: ReactNode;
  children?: ReactNode;
  disabled?: boolean;
  actions?: ReactNode;
  className?: string;
}) {
  const description = useId();
  const selected = choice.selected === value;
  return (
    <li
      className={["ai-service-row", className].filter(Boolean).join(" ")}
      data-selected={selected}
    >
      <label className="ai-service-choice">
        <span className="ai-choice-mark">
          <input
            type="radio"
            name={choice.group}
            value={value}
            aria-label={name}
            aria-describedby={summary ? description : undefined}
            checked={selected}
            disabled={disabled}
            aria-disabled={disabled || choice.busy}
            // Reapplying the default can redirect a restored text draft.
            onClick={() => {
              if (!disabled && !choice.busy && selected) choice.choose(value);
            }}
            onChange={() => {
              if (!disabled && !choice.busy && !selected) choice.choose(value);
            }}
          />
          {selected && <Check size={18} strokeWidth={2.5} aria-hidden="true" />}
        </span>
        <span className="ai-service-details">
          <Text weight="bold">{name}</Text>
          {summary && (
            <Text
              id={description}
              className="ai-choice-summary"
              kind="meta"
              color="gray"
            >
              {summary}
            </Text>
          )}
        </span>
      </label>
      {actions && <div className="ai-service-actions">{actions}</div>}
      {children}
    </li>
  );
}
