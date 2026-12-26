import type { ReasoningControl } from "./parameters.mts";

// "none" is the historical, stored spelling of "let the service decide".
// A provider's literal effort "none" is a different action, stored as "off".
export function budgetValue(value: string): number | undefined {
  if (!/^budget:(0|[1-9]\d{0,14})$/.test(value)) return;
  return Number(value.slice(7));
}

export function acceptsReasoning(control: ReasoningControl, value: string) {
  if (control.options.some((option) => option.value === value)) return true;
  const budget = budgetValue(value);
  return (
    control.kind === "budget" &&
    budget !== undefined &&
    budget >= (control.min ?? 1) &&
    budget <= (control.max ?? Infinity)
  );
}

export function isLevel(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9_-]{0,31}$/.test(value) &&
    ![
      "none",
      "off",
      "on",
      "auto",
      "default",
      "budget",
      "disabled",
      "enabled",
    ].includes(value)
  );
}
