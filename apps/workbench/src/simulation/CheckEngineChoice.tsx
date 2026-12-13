import { SegmentedControl } from "@radix-ui/themes";
import type { CheckEngine } from "../generated/CheckEngine";

export function CheckEngineChoice({
  value,
  onChange,
  disabled,
}: {
  value: CheckEngine;
  onChange: (engine: CheckEngine) => void;
  disabled?: boolean;
}) {
  return (
    <SegmentedControl.Root
      value={value}
      disabled={disabled}
      aria-label="计算引擎"
      onValueChange={(v) => onChange(v as CheckEngine)}
    >
      <SegmentedControl.Item value="auto">自动</SegmentedControl.Item>
      <SegmentedControl.Item value="compatibility">原版</SegmentedControl.Item>
    </SegmentedControl.Root>
  );
}
