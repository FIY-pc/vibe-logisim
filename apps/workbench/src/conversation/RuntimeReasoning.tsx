import { useState } from "react";
import { Flex, Select } from "@radix-ui/themes";
import { Button, Text, TextField } from "../design/ui";
import {
  acceptsReasoning,
  budgetValue,
} from "../../../../packages/agent-runtime/src/models/choice.mts";
import type { ReasoningControl } from "../../../../packages/agent-runtime/src/models/parameters.mts";
import { effortLabel, ReasoningScale, type Reasoning } from "./ReasoningScale";

// A service default omits the parameter. It isn't a stop below "low".
const modes = new Map([
  ["none", "由服务决定"],
  ["auto", "自动思考"],
  ["on", "开启思考"],
  ["off", "关闭思考"],
]);
export function choiceLabel(value: string) {
  const budget = budgetValue(value);
  return budget != null
    ? budget + " token"
    : (modes.get(value) ?? effortLabel(value));
}

const fixed: ReasoningControl = { kind: "none", options: [] };

export function runtimeReasoning(
  control: ReasoningControl = fixed,
  current: string,
) {
  if (control.kind === "none" && current === "none") return;
  const options =
    control.kind === "none" ? [{ value: "none" }] : control.options;
  return {
    control,
    current,
    unavailable: current !== "none" && !acceptsReasoning(control, current),
    options: options.map(({ value }) => ({ value, label: choiceLabel(value) })),
  };
}

// Omitting a parameter is a setting, not a sixth level. Keep the explicit
// off/auto actions and only offer to undo a real conversation override.
export function conversationReasoning(
  control: ReasoningControl = fixed,
  current: string,
  baseline: string,
) {
  const choice = runtimeReasoning(control, current);
  if (!choice && current === baseline) return;
  const options = choice?.options.filter((o) => o.value !== "none") ?? [];
  return {
    control,
    current: current === "none" ? null : current,
    unavailable: choice?.unavailable,
    options:
      current === baseline &&
      options.length === 1 &&
      options[0].value === current &&
      control.kind !== "budget"
        ? []
        : options,
    reset:
      current === baseline
        ? undefined
        : {
            value: baseline,
            label:
              baseline === "none"
                ? "恢复默认思考方式"
                : "恢复为「" + choiceLabel(baseline) + "」",
          },
  };
}

function BudgetInput({
  control,
  disabled,
  value,
  change,
  apply,
}: {
  control: ReasoningControl;
  disabled: boolean;
  value: string;
  change: (value: string) => void;
  apply?: () => void;
}) {
  const min = control.min ?? 1;
  const limit = control.max == null ? "至少 " + min : min + "–" + control.max;
  const invalid = !!value && !acceptsReasoning(control, "budget:" + value);
  return (
    <TextField.Root
      aria-label="思考预算（token）"
      type="number"
      inputMode="numeric"
      min={min}
      max={control.max}
      step={1}
      required={!apply}
      placeholder={limit}
      disabled={disabled}
      aria-invalid={invalid}
      value={value}
      onChange={(event) => change(event.target.value)}
      onKeyDown={(event) => {
        if (apply && event.key === "Enter") {
          event.preventDefault();
          event.stopPropagation();
          if (value && !invalid) apply();
        }
      }}
    >
      <TextField.Slot side="right">{invalid ? limit : "token"}</TextField.Slot>
    </TextField.Root>
  );
}

export type ReasoningChoice = NonNullable<ReturnType<typeof runtimeReasoning>>;

export function ReasoningField({
  choice,
  change,
  disabled,
  container,
}: {
  choice: ReasoningChoice;
  change: (value: string) => void;
  disabled: boolean;
  container?: HTMLElement;
}) {
  const { control, current: value } = choice;
  const hasBudget = control.kind === "budget";
  const editingBudget = hasBudget && value.startsWith("budget:");
  return (
    <Flex direction="column" gap="2">
      <Text>{control.kind === "levels" ? "默认思考深度" : "默认思考方式"}</Text>
      <Select.Root
        disabled={disabled}
        value={editingBudget ? "budget:" : value}
        onValueChange={change}
      >
        <Select.Trigger aria-label="服务默认思考深度" />
        <Select.Content container={container}>
          {choice.unavailable && !editingBudget && (
            <Select.Item value={value} disabled>
              {choiceLabel(value)}（不可用）
            </Select.Item>
          )}
          {choice.options.map(({ value, label }) => (
            <Select.Item key={value} value={value}>
              {label}
            </Select.Item>
          ))}
          {hasBudget && <Select.Item value="budget:">指定思考预算</Select.Item>}
        </Select.Content>
      </Select.Root>
      {editingBudget && (
        <BudgetInput
          control={control}
          disabled={disabled}
          value={value.slice("budget:".length)}
          change={(amount) => change("budget:" + amount)}
        />
      )}
    </Flex>
  );
}

export function QuickReasoning({
  reasoning,
  choose,
  disabled,
}: {
  reasoning: Reasoning;
  choose: (value: string) => void;
  disabled: boolean;
}) {
  const { current, control, options } = reasoning;
  const [amount, setAmount] = useState(() =>
    String(budgetValue(current ?? "") ?? ""),
  );
  // The external harness supplies its own scale, including persistent mode.
  if (!control)
    return (
      <ReasoningScale
        reasoning={reasoning}
        choose={choose}
        disabled={disabled}
      />
    );
  const levels = options.filter(({ value }) => !modes.has(value));
  // Named levels from newer services must fit and remain readable.
  const scale =
    levels.length >= 2 &&
    levels.length <= 6 &&
    levels.every(
      ({ label, value }) => label.length <= 2 && value !== "persistent",
    );
  const actions = scale
    ? options.filter(({ value }) => modes.has(value))
    : options;
  const apply = () => choose("budget:" + amount);
  const reset = reasoning.reset;
  if (!options.length && !reasoning.unavailable && control.kind !== "budget")
    return null;
  return (
    <Flex
      direction="column"
      gap="2"
      mt={
        actions.length || reasoning.unavailable || control.kind === "budget"
          ? "2"
          : "0"
      }
    >
      {reasoning.unavailable && current && (
        <Flex align="center" gap="2" wrap="wrap">
          <Text role="status" color="gray">
            原设置「{choiceLabel(current)}」已不可用
          </Text>
          {reset && "value" in reset && (
            <Button
              className="ai-reset-effort"
              type="button"
              variant="soft"
              disabled={disabled}
              onClick={() => choose(reset.value)}
            >
              {reset.label}
            </Button>
          )}
        </Flex>
      )}
      {actions.length > 0 && (
        <Flex gap="2" wrap="wrap" className="ai-reasoning-actions">
          {actions.map(({ value, label }) => (
            <Button
              key={value}
              type="button"
              variant="soft"
              color={current === value ? undefined : "gray"}
              aria-pressed={current === value}
              disabled={disabled}
              onClick={() => choose(value)}
            >
              {label}
            </Button>
          ))}
        </Flex>
      )}
      {scale && (
        <ReasoningScale
          reasoning={{ ...reasoning, options: levels }}
          idleLabel={current ? choiceLabel(current) : undefined}
          choose={choose}
          disabled={disabled}
        />
      )}
      {control.kind === "budget" && (
        <Flex gap="2" align="center" className="ai-reasoning-budget">
          <BudgetInput
            control={control}
            value={amount}
            change={setAmount}
            disabled={disabled}
            apply={apply}
          />
          <Button
            type="button"
            variant="soft"
            disabled={
              disabled || !acceptsReasoning(control, "budget:" + amount)
            }
            onClick={apply}
          >
            使用预算
          </Button>
        </Flex>
      )}
    </Flex>
  );
}
