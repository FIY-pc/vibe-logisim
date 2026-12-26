import type {
  ConnectionComponent,
  ConnectionEnd,
  ConnectionPeer,
  ConnectionIndex,
  ConnectionWire,
  SignalTarget,
} from "../../../../sdk/typescript/index.ts";
export * from "../../../../sdk/typescript/connectivity.ts";

export function componentName(component: ConnectionComponent) {
  return (
    component.selector?.label || component.displayName || component.factoryName
  );
}
export function portName(component: ConnectionComponent, end: ConnectionEnd) {
  const roles: Record<string, string> = {
    circuitInput: "输入引脚",
    circuitOutput: "输出引脚",
  };
  if (end.semanticRole && roles[end.semanticRole])
    return roles[end.semanticRole];
  const native = (end.runtimeTooltip || "").split(":")[0].trim();
  const register: Record<string, string> = {
    Output: "当前值 Q",
    Data: "写入值 D",
  };
  const names: Record<string, string> = {
    Output: "输出",
    Input: "输入",
    Data: "数据",
    Address: "地址",
    Clock: "时钟",
    Clear: "清零",
    Enable: "使能",
    "Chip select": "片选",
    Preset: "置位",
    Select: "选择",
    Store: "写入",
    Load: "读取",
    Carry: "进位",
  };
  return (
    (component.factoryName === "Register" && register[native]) ||
    names[native] ||
    native ||
    `端口 ${end.index}`
  );
}
export function bitRange(bits: number[]) {
  const sorted = [...new Set(bits)].sort((a, b) => a - b),
    ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const first = sorted[i];
    let last = first;
    while (sorted[i + 1] === last + 1) last = sorted[++i];
    ranges.push(first === last ? String(first) : `${last}:${first}`);
  }
  return ranges.join(", ");
}
export function bitMapping(pairs: ConnectionPeer["pairs"]) {
  const sorted = [...pairs].sort((a, b) => a.from - b.from || a.to - b.to);
  if (!sorted.length) return "";
  if (sorted.every((p) => p.to - p.from === sorted[0].to - sorted[0].from))
    return `所选 [${bitRange(sorted.map((p) => p.from))}] → 此端口 [${bitRange(sorted.map((p) => p.to))}]`;
  return `逐位映射 ${sorted.map((p) => `${p.from}→${p.to}`).join(", ")}`;
}
export function portSignal(
  component: ConnectionComponent,
  end: ConnectionEnd,
): SignalTarget {
  return {
    bits: end.netBits ?? [],
    origin: { componentId: component.componentId, endIndex: end.index },
    label: `${componentName(component)} · ${portName(component, end)}`,
  };
}
export function wireSignal(
  index: ConnectionIndex,
  wire: ConnectionWire,
): SignalTarget | null {
  const bundle = wire.bundleId ? index.bundles.get(wire.bundleId) : undefined;
  if (!bundle?.valid || !bundle.width || !bundle.bitNets.some((b) => b.netId))
    return null;
  return {
    bits: bundle.bitNets,
    origin: null,
    label: `导线 · ${bundle.width} 位`,
  };
}
