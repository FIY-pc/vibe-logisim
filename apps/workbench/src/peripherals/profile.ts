import { MIN_CLOCK_FREQUENCY } from "../../../../sdk/typescript/index.ts";
import type { Peripheral } from "../../../../sdk/typescript/index.ts";

export interface Key {
  code: string;
  label: string;
  bits: string;
}

type Images = Record<string, string>;
export interface Profile {
  version: 1;
  device: string;
  inputs: Record<string, number>;
  outputs: Record<string, number>;
  commit: string;
  frequency?: number;
  summary?: Record<string, string>;
  watch?: string[];
  pointer?: { pin: string };
  keyboard?: { pin: string; keys: Key[] };
  screen?: {
    width: number;
    height: number;
    origin: [number, number];
    step: [number, number];
    size: number;
    xBits: number;
    yBits: number;
    scene: string;
    sprites: string[];
    backgrounds: Images;
    tiles: Images;
  };
}

const uint = (v: number, max: number) =>
  Number.isInteger(v) && v >= 0 && v <= max;
const positive = (v: number, max: number) => uint(v, max) && v > 0;
const label = (v: unknown) =>
  typeof v === "string" && v.trim() && v.length <= 128;

export function images(map: Images) {
  const entries = Object.entries(map);
  return (
    entries.length <= 64 &&
    entries.every(([id, src]) => {
      if (
        !/^\d+$/.test(id) ||
        typeof src !== "string" ||
        !/^data:image\/png;base64,[a-zA-Z0-9+/]+=*$/.test(src)
      )
        return false;
      const data = atob(src.slice(22, 54));
      const header = new DataView(
        Uint8Array.from(data, (c) => c.charCodeAt(0)).buffer,
      );
      return (
        header.getUint32(0) === 0x89504e47 &&
        positive(header.getUint32(16), 2048) &&
        positive(header.getUint32(20), 2048)
      );
    })
  );
}

/** Data only. No remote URLs, scripts, expressions or implicit input writes. */
export function parseProfile(text: string): Profile {
  try {
    if (text.length > 1048576) throw Error();
    const p = JSON.parse(text) as Profile;
    const dictionary = (v: unknown) =>
      v && typeof v === "object" && !Array.isArray(v);
    if (
      !dictionary(p.inputs) ||
      !dictionary(p.outputs) ||
      (p.summary !== undefined && !dictionary(p.summary)) ||
      typeof p.commit !== "string"
    )
      throw Error();
    const names = [...Object.keys(p.inputs), ...Object.keys(p.outputs)];
    const out = (n: string) => Object.hasOwn(p.outputs, n);
    if (
      p.version !== 1 ||
      (p.frequency !== undefined &&
        (!Number.isSafeInteger(p.frequency) ||
          p.frequency < MIN_CLOCK_FREQUENCY)) ||
      !label(p.device) ||
      names.length > 64 ||
      new Set(names).size !== names.length ||
      names.some(
        (n) => !label(n) || !positive(out(n) ? p.outputs[n] : p.inputs[n], 64),
      ) ||
      !Object.keys(p.outputs).length ||
      (p.commit !== "" && !out(p.commit))
    )
      throw Error();
    if (
      p.summary &&
      (Object.keys(p.summary).length > 6 ||
        Object.entries(p.summary).some(
          ([n, title]) => !out(n) || !label(title),
        ))
    )
      throw Error();
    if (
      p.watch &&
      (!Array.isArray(p.watch) || p.watch.length > 12 || !p.watch.every(label))
    )
      throw Error();
    const k = p.keyboard;
    if (
      k &&
      (!label(k.pin) ||
        !Array.isArray(k.keys) ||
        !positive(k.keys.length, 16) ||
        new Set(k.keys.map((x) => x.code)).size !== k.keys.length ||
        k.keys.some(
          (x) =>
            !label(x.label) ||
            !label(x.code) ||
            !/^((Arrow(Left|Right|Up|Down))|Key[A-Z]|Digit[0-9])$/.test(
              x.code,
            ) ||
            typeof x.bits !== "string" ||
            !/^[01!]{1,64}$/.test(x.bits),
        ))
    )
      throw Error();
    const s = p.screen;
    if (
      p.pointer !== undefined &&
      (!dictionary(p.pointer) ||
        !s ||
        !label(p.pointer.pin) ||
        p.pointer.pin === k?.pin)
    )
      throw Error();
    if (s) {
      const pair = (v: number[]) =>
        Array.isArray(v) && v.length === 2 && v.every((n) => uint(n, 2048));
      if (
        !dictionary(s.backgrounds) ||
        !dictionary(s.tiles) ||
        !label(s.scene) ||
        !positive(s.width, 2048) ||
        !positive(s.height, 2048) ||
        !pair(s.origin) ||
        !pair(s.step) ||
        !positive(s.size, 512) ||
        !positive(s.xBits, 16) ||
        !positive(s.yBits, 16) ||
        !out(s.scene) ||
        !Array.isArray(s.sprites) ||
        !positive(s.sprites.length, 32) ||
        s.sprites.some(
          (n) =>
            !label(n) ||
            !out(n) ||
            p.outputs[n] <= s.xBits + s.yBits ||
            p.outputs[n] > 32,
        ) ||
        !images(s.backgrounds) ||
        !images(s.tiles)
      )
        throw Error();
    }
    return p;
  } catch {
    throw new Error("无法读取外设描述。请检查版本、接口、按键和内嵌 PNG。");
  }
}

export function matches(profile: Profile, panel: Peripheral) {
  return (
    panel.ports.length ===
      Object.keys(profile.inputs).length +
        Object.keys(profile.outputs).length &&
    panel.ports.every(
      (p) => (p.input ? profile.inputs : profile.outputs)[p.name] === p.width,
    )
  );
}

export function layers(
  screen: NonNullable<Profile["screen"]>,
  snapshot: Peripheral,
) {
  const words = new Map(
    snapshot.ports.map((p) => [
      p.name,
      p.bits && /^[01]+$/.test(p.bits) ? parseInt(p.bits, 2) : null,
    ]),
  );
  const scene = words.get(screen.scene);
  if (scene == null || !screen.backgrounds[scene]) return null;
  const tiles = [];
  for (const name of screen.sprites.slice().reverse()) {
    const word = words.get(name);
    if (word == null) return null;
    const x = word % 2 ** screen.xBits;
    const y = Math.floor(word / 2 ** screen.xBits) % 2 ** screen.yBits;
    const id = Math.floor(word / 2 ** (screen.xBits + screen.yBits));
    if (!id) continue;
    if (!screen.tiles[id]) return null;
    tiles.push({
      name,
      src: screen.tiles[id],
      x,
      y,
      left: screen.origin[0] + x * screen.step[0],
      top: screen.origin[1] + y * screen.step[1],
    });
  }
  return { background: screen.backgrounds[scene], tiles };
}

/** Freeze device data alone. Drop unrecognized fields, including nested metadata. */
export function portableProfile(raw: string) {
  const {
    version,
    device,
    inputs,
    outputs,
    commit,
    frequency,
    summary,
    watch,
    keyboard,
    pointer,
    screen,
  } = parseProfile(raw);
  const data: Profile = {
    version,
    device,
    inputs,
    outputs,
    commit,
    frequency,
    summary,
    watch,
  };
  if (pointer) data.pointer = { pin: pointer.pin };
  if (keyboard)
    data.keyboard = {
      pin: keyboard.pin,
      keys: keyboard.keys.map(({ code, label, bits }) => ({
        code,
        label,
        bits,
      })),
    };
  if (screen) {
    const {
      width,
      height,
      origin,
      step,
      size,
      xBits,
      yBits,
      scene,
      sprites,
      backgrounds,
      tiles,
    } = screen;
    data.screen = {
      width,
      height,
      origin,
      step,
      size,
      xBits,
      yBits,
      scene,
      sprites,
      backgrounds,
      tiles,
    };
  }
  return data;
}
