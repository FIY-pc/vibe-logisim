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
  const stream = pointerStream(write);
  const sample = (event: PointerEvent) =>
    pointerWord(
      screen.getBoundingClientRect(),
      event.clientX,
      event.clientY,
      held !== null,
    );
  function release() {
    const id = held;
    held = null;
    if (id !== null && screen.hasPointerCapture(id))
      screen.releasePointerCapture(id);
  }
  function cancel() {
    release();
    stream.edge(0);
  }
  function down(e: PointerEvent) {
    if (e.pointerType !== "mouse" || e.button !== 0 || held !== null) return;
    e.preventDefault();
    screen.setPointerCapture(e.pointerId);
    held = e.pointerId;
    focusKeys();
    stream.edge(sample(e));
  }
  function move(e: PointerEvent) {
    if (e.pointerType !== "mouse") return;
    if (held === null) {
      if (e.buttons || !document.hasFocus()) return;
    } else {
      if (held !== e.pointerId) return;
      if (!(e.buttons & 1)) return cancel();
    }
    stream.move(sample(e));
  }
  function up(e: PointerEvent) {
    if (e.pointerId !== held || e.button !== 0) return;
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
  window.addEventListener("blur", cancel, options);
  document.addEventListener("visibilitychange", visibility, options);
  return () => {
    listeners.abort();
    cancel();
  };
}
