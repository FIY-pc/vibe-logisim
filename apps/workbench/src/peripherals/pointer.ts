import { mouseAxes, type MouseAxis, type MouseGroup } from "./mouse";

type Rect = Pick<DOMRect, "left" | "top" | "width" | "height">;

export function mouseCoordinate(d: number, length: number, axis: MouseAxis) {
  const { start, end } = axis;
  const count = Math.abs(end - start) + 1;
  const i = Math.max(0, Math.min(count - 1, Math.floor((d * count) / length)));
  return start <= end ? start + i : start - i;
}

/** The legacy single-pin protocol uses two bytes, left button and validity. */
export function pointerWord(
  rect: Rect,
  x: number,
  y: number,
  pressed: boolean,
) {
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  const byte = { start: 0, end: 255, width: 8 };
  return (
    0x20000 |
    (pressed ? 0x10000 : 0) |
    (mouseCoordinate(y - rect.top, rect.height, byte) << 8) |
    mouseCoordinate(x - rect.left, rect.width, byte)
  );
}

/** DOM reports secondary before auxiliary. Our bus follows physical order:
 * left, middle, right, back, forward. The packed input keeps valid at bit 17. */
export function mouseButtons(buttons: number) {
  return (buttons & 25) | ((buttons & 2) << 1) | ((buttons & 4) >> 1);
}

export function packMouse(word: number, buttons: number) {
  return word ? word | ((mouseButtons(buttons) & 30) << 17) : 0;
}

export type MousePorts = {
  version: MouseGroup["data"]["version"];
  y: string;
  buttons: string;
  valid: string;
  axes: [MouseAxis, MouseAxis];
};

export function mousePortsFor(group: MouseGroup): MousePorts {
  return {
    version: group.data.version,
    y: group.y.id,
    buttons: group.buttons.id,
    valid: group.valid.id,
    axes: mouseAxes(group),
  };
}

// A four-port mouse quantizes the physical position exactly once. Only the
// legacy single-pin input goes through the packed word. Zero cancels either.
export type PointerValue = number | { x: number; y: number; buttons: number };
export function mouseSample(
  rect: Rect,
  x: number,
  y: number,
  buttons: number,
  ports?: MousePorts,
): PointerValue {
  if (!ports)
    return packMouse(pointerWord(rect, x, y, !!(buttons & 1)), buttons);
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  return {
    x: mouseCoordinate(x - rect.left, rect.width, ports.axes[0]),
    y: mouseCoordinate(y - rect.top, rect.height, ports.axes[1]),
    buttons: mouseButtons(buttons),
  };
}

export function pointerValues(
  id: string,
  word: PointerValue,
  ports?: MousePorts,
) {
  const bits = (n: number, width: number) =>
    (n < 0 ? n + 2 ** width : n).toString(2).padStart(width, "0");
  if (!ports && typeof word === "number") return { [id]: bits(word, 32) };
  if (!ports || (typeof word === "number" && word !== 0))
    throw new Error("鼠标输入与端口不匹配。");
  const { x, y, buttons } = word || { x: 0, y: 0, buttons: 0 };
  return {
    [id]: bits(x, ports.axes[0].width),
    [ports.y]: bits(y, ports.axes[1].width),
    [ports.buttons]: bits(buttons, 5),
    [ports.valid]: word ? "1" : "0",
  };
}

export type WritePointer = (
  word: PointerValue,
  press?: boolean,
) => Promise<number | null>;

function equal(a: PointerValue, b: PointerValue) {
  return (
    a === b ||
    (typeof a !== "number" &&
      typeof b !== "number" &&
      a.x === b.x &&
      a.y === b.y &&
      a.buttons === b.buttons)
  );
}

// The simulation orders commands at call time. Reserve every edge immediately.
// At most one move is in flight. An edge includes its own coordinates and
// supersedes any unsent move, even if the previous command hasn't replied.
export function pointerStream(write: WritePointer) {
  let moving = false;
  let latest: PointerValue | undefined;
  let last: PointerValue = 0;
  function move(word: PointerValue) {
    if (moving) {
      latest = word;
      return;
    }
    if (equal(last, word)) return;
    moving = true;
    last = word;
    void write(word).then((sequence) => {
      moving = false;
      if (sequence === null && last === word) last = -1;
      const next = latest;
      latest = undefined;
      if (next !== undefined) move(next);
    });
  }
  function edge(word: PointerValue, press = false) {
    latest = undefined;
    if (!word && !last) return;
    last = word;
    void write(word, press);
  }
  return { move, edge };
}

export interface PointerInput {
  write: WritePointer;
  focusKeys: () => void;
  ports?: MousePorts;
}

export function trackPointer(
  screen: HTMLElement,
  { write, focusKeys, ports }: PointerInput,
) {
  let held: number | null = null;
  let pressed = 0;
  const stream = pointerStream(write);
  function sample(event: PointerEvent) {
    const rect = screen.getBoundingClientRect();
    if (screen.hasAttribute("data-pad") && rect.width && rect.height) {
      screen.style.setProperty(
        "--point-x",
        100 *
          Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) +
          "%",
      );
      screen.style.setProperty(
        "--point-y",
        100 *
          Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) +
          "%",
      );
    }
    screen.toggleAttribute("data-tracking", true);
    screen.toggleAttribute("data-held", !!pressed);
    return mouseSample(rect, event.clientX, event.clientY, pressed, ports);
  }
  function release() {
    const id = held;
    held = null;
    pressed = 0;
    if (id !== null && screen.hasPointerCapture(id))
      screen.releasePointerCapture(id);
  }
  function cancel() {
    release();
    screen.removeAttribute("data-tracking");
    screen.removeAttribute("data-held");
    stream.edge(0);
  }
  function down(e: PointerEvent) {
    if (
      e.pointerType !== "mouse" ||
      !(e.buttons & 31) ||
      held !== null ||
      !document.hasFocus()
    )
      return;
    screen.setPointerCapture(e.pointerId);
    held = e.pointerId;
    pressed = e.buttons & 31;
    focusKeys();
    stream.edge(sample(e), true);
  }
  function move(e: PointerEvent) {
    if (e.pointerType !== "mouse" || !document.hasFocus()) return;
    if (held === null) {
      if (e.buttons) return;
    } else {
      if (held !== e.pointerId) return;
      // With a chord, intermediate presses/releases are pointermove
      // events. They must reserve an edge just like the first and last.
      const next = e.buttons & 31;
      if (!next) return cancel();
      if (next !== pressed) {
        pressed = next;
        return stream.edge(sample(e));
      }
    }
    stream.move(sample(e));
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== held) return;
    e.preventDefault();
    if (!document.hasFocus()) return cancel();
    release();
    stream.edge(sample(e));
  }
  function lost(e: PointerEvent) {
    if (e.pointerId === held) cancel();
  }
  function visibility() {
    if (document.hidden) cancel();
  }
  const listeners = new window.AbortController();
  const options = { signal: listeners.signal };
  screen.addEventListener("pointerdown", down, options);
  screen.addEventListener("pointermove", move, options);
  screen.addEventListener("pointerup", up, options);
  screen.addEventListener("pointercancel", lost, options);
  screen.addEventListener("lostpointercapture", lost, options);
  const prevent = (e: Event) => e.preventDefault();
  for (const name of ["contextmenu", "auxclick", "mousedown", "mouseup"])
    screen.addEventListener(name, prevent, options);
  window.addEventListener("blur", cancel, options);
  document.addEventListener("visibilitychange", visibility, options);
  return {
    cancel,
    dispose() {
      listeners.abort();
      cancel();
    },
  };
}
