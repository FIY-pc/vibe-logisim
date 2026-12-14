/** A root Pin carries two normalized bytes, left button and validity.
 * Zero cancels a gesture and is distinct from a release at (0, 0). */
export function pointerWord(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  x: number,
  y: number,
  pressed: boolean,
) {
  if (!(rect.width > 0 && rect.height > 0)) return 0;
  const axis = (v: number) => Math.max(0, Math.min(255, Math.floor(v * 256)));
  return (
    0x20000 |
    (pressed ? 0x10000 : 0) |
    (axis((y - rect.top) / rect.height) << 8) |
    axis((x - rect.left) / rect.width)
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
  y: string;
  buttons: string;
  valid: string;
  maxX: number;
  maxY: number;
};

export function pointerValues(id: string, word: number, ports?: MousePorts) {
  const bits = (n: number, width: number) => n.toString(2).padStart(width, "0");
  if (!ports) return { [id]: bits(word, 32) };
  const axis = (v: number, max: number) =>
    bits(Math.floor((v * (max + 1)) / 256), 8);
  return {
    [id]: axis(word & 255, ports.maxX),
    [ports.y]: axis((word >>> 8) & 255, ports.maxY),
    [ports.buttons]: bits(((word >>> 16) & 1) | ((word >>> 17) & 30), 5),
    [ports.valid]: bits((word >>> 17) & 1, 1),
  };
}

export type WritePointer = (word: number) => Promise<number | null>;

// The simulation orders commands at call time. Reserve every edge immediately.
// At most one move is in flight. An edge includes its own coordinates and
// supersedes any unsent move, even if the previous command hasn't replied.
export function pointerStream(write: WritePointer) {
  let moving = false;
  let latest: number | undefined;
  let last = 0;
  function move(word: number) {
    if (moving) {
      latest = word;
      return;
    }
    if (last === word) return;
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
  function edge(word: number) {
    latest = undefined;
    if (!word && !last) return;
    last = word;
    void write(word);
  }
  return { move, edge };
}

export function trackPointer(
  screen: HTMLElement,
  write: WritePointer,
  focusKeys: () => void,
) {
  let held: number | null = null;
  let pressed = 0;
  const stream = pointerStream(write);
  const sample = (event: PointerEvent) =>
    packMouse(
      pointerWord(
        screen.getBoundingClientRect(),
        event.clientX,
        event.clientY,
        !!(pressed & 1),
      ),
      pressed,
    );
  function release() {
    const id = held;
    held = null;
    pressed = 0;
    if (id !== null && screen.hasPointerCapture(id))
      screen.releasePointerCapture(id);
  }
  function cancel() {
    release();
    stream.edge(0);
  }
  function down(e: PointerEvent) {
    if (e.pointerType !== "mouse" || !(e.buttons & 31) || held !== null) return;
    // Prevent compatibility mouse events below so browser mouse shortcuts can be cancelled.
    screen.setPointerCapture(e.pointerId);
    held = e.pointerId;
    pressed = e.buttons & 31;
    focusKeys();
    stream.edge(sample(e));
  }
  function move(e: PointerEvent) {
    if (e.pointerType !== "mouse") return;
    if (held === null) {
      if (e.buttons || !document.hasFocus()) return;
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
    release();
    stream.edge(sample(e));
  }
  function lost(e: PointerEvent) {
    if (e.pointerId === held) cancel();
  }
  function visibility() {
    if (document.hidden) cancel();
  }
  const listeners = new AbortController();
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
  return () => {
    listeners.abort();
    cancel();
  };
}
