import type { PortState, Signal } from "../../../../sdk/typescript/index.ts";
export {
  signalOf,
  componentState,
  traced,
} from "../../../../sdk/typescript/index.ts";

/** A port or input value as the canvas and inspector show it. */
export function formatSignal(port: PortState | Signal | undefined): string {
  if (!port) return "—";
  if (port.value === undefined) {
    const bits = port.bits.replaceAll(" ", "");
    if (/^[xX?]+$/.test(bits)) return `未知 · ${port.width}位`;
    if (/^[Ee]+$/.test(bits)) return `错误 · ${port.width}位`;
    return bits || "未知";
  }
  return port.width === 1
    ? String(port.value)
    : `0x${port.value
        .toString(16)
        .toUpperCase()
        .padStart(Math.ceil(port.width / 4), "0")}`;
}
