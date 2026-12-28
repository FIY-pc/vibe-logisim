import { createContext, useContext } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import type { CheckEngine } from "../../../../sdk/typescript/index.ts";

import type { CompatibilityIssue } from "../workspace/documents";

export const CompatibilityProblem = createContext<
  CompatibilityIssue | undefined
>(undefined);

export function CheckEngineChoice({
  value,
  onChange,
  disabled,
  autoLabel = "自动",
}: {
  value: CheckEngine;
  onChange: (engine: CheckEngine) => void;
  disabled?: boolean;
  autoLabel?: string;
}) {
  if (useContext(CompatibilityProblem)) return null;
  return (
    <SegmentedControl.Root
      value={value}
      disabled={disabled}
      aria-label="计算引擎"
      onValueChange={(v) => onChange(v as CheckEngine)}
    >
      <SegmentedControl.Item value="auto">{autoLabel}</SegmentedControl.Item>
      <SegmentedControl.Item value="compatibility">原版</SegmentedControl.Item>
    </SegmentedControl.Root>
  );
}
