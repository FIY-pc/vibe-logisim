import type { DisplayDefinition } from "./device.ts";

export type VramKind = "pixel" | "text";
export interface Vram {
  kind: VramKind;
  width: number;
  height: number;
  bits: number;
}

interface Preset {
  label: string;
  name: string;
  keywords: string;
  sizes: [number, number][];
  formats: [number, string][];
  initial: Vram;
}

export const vramScreens: Record<VramKind, Preset> = {
  pixel: {
    label: "显存像素屏",
    name: "Pixel VRAM Display",
    keywords:
      "像素显存屏 像素显示器 帧缓冲 屏幕 Pixel Display Pixel Screen Framebuffer VGA RGB332 RGB565",
    sizes: [
      [32, 32],
      [64, 64],
      [128, 64],
      [128, 96],
    ],
    formats: [
      [1, "黑白"],
      [4, "VGA 16 色"],
      [8, "RGB332"],
      [16, "RGB565"],
    ],
    initial: { kind: "pixel", width: 64, height: 64, bits: 8 },
  },
  text: {
    label: "字符显存屏",
    name: "Text VRAM Display",
    keywords:
      "显存字符屏 字符屏 字符显示器 屏幕 Text Display Character Display Text Screen ASCII VGA",
    sizes: [
      [32, 16],
      [40, 25],
      [80, 25],
    ],
    formats: [
      [8, "ASCII"],
      [16, "彩色 ASCII"],
    ],
    initial: { kind: "text", width: 40, height: 25, bits: 8 },
  },
};

export function vramSize({ kind, width, height }: Vram): [number, number] {
  if (kind === "text") return [width * 8, height * 16];
  const scale = width === 32 ? 5 : width === 64 ? 3 : 2;
  return [width * scale, height * scale];
}

export function vramDefinition(vram: Vram): DisplayDefinition & { vram: Vram } {
  const { width, height, bits } = vram;
  return {
    version: 1,
    vram,
    size: vramSize(vram),
    inputs: [
      { name: "Addr", width: Math.ceil(Math.log2(width * height)) },
      { name: "Data", width: bits },
      { name: "WE", width: 1 },
      { name: "Clk", width: 1 },
      { name: "Clr", width: 1 },
    ],
    update: "live",
    layers: [],
  };
}

// Called after validating the ordinary display envelope. A malformed
// descriptor must not resize an allocation or reinterpret a panel's pins.
export function validVram(definition: DisplayDefinition) {
  const { vram, inputs, layers, update, size } = definition;
  if (
    !vram ||
    (vram.kind !== "pixel" && vram.kind !== "text") ||
    Object.keys(vram).length !== 4 ||
    layers.length ||
    update !== "live"
  )
    return false;
  const { sizes, formats } = vramScreens[vram.kind];
  if (
    !sizes.some(([w, h]) => w === vram.width && h === vram.height) ||
    !formats.some(([bits]) => bits === vram.bits)
  )
    return false;
  const expected = vramDefinition(vram);
  return (
    expected.inputs.length === inputs.length &&
    expected.inputs.every(
      ({ name, width }, i) =>
        name === inputs[i].name && width === inputs[i].width,
    ) &&
    expected.size.every((n, i) => n === size[i])
  );
}

export const vga = [
  0x000000, 0x0000aa, 0x00aa00, 0x00aaaa, 0xaa0000, 0xaa00aa, 0xaa5500,
  0xaaaaaa, 0x555555, 0x5555ff, 0x55ff55, 0x55ffff, 0xff5555, 0xff55ff,
  0xffff55, 0xffffff,
];

const channel = (raw: number, max: number) => Math.round((raw * 255) / max);

export function pixelColor(value: number, bits: number) {
  if (bits === 1) return value ? 0xffffff : 0;
  if (bits === 4) return vga[value];
  const red = bits === 8 ? channel(value >> 5, 7) : channel(value >> 11, 31);
  const green =
    bits === 8 ? channel((value >> 2) & 7, 7) : channel((value >> 5) & 63, 63);
  const blue = bits === 8 ? channel(value & 3, 3) : channel(value & 31, 31);
  return (red << 16) | (green << 8) | blue;
}

export function textCell(value: number, bits: number) {
  const byte = value & 255;
  return {
    char: byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : " ",
    foreground: bits === 8 ? 7 : (value >> 8) & 15,
    background: bits === 8 ? 0 : value >> 12,
  };
}

/** Accept only a complete frame. The engine owns memory, including while
 * the user is looking at another instance. Never reconstruct writes here. */
export function vramCells({ width, height, bits }: Vram, frame?: string) {
  const digits = Math.ceil(bits / 4);
  if (
    !frame ||
    frame.length !== width * height * digits ||
    !(bits === 1 ? /^[01]+$/ : /^[0-9a-f]+$/).test(frame)
  )
    return;
  const cells = new Uint16Array(width * height);
  for (let i = 0, j = 0; i < cells.length; i++, j += digits)
    cells[i] = parseInt(frame.slice(j, j + digits), 16);
  return cells;
}
