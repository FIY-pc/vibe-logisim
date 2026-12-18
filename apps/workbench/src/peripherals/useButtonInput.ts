import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { Circuit, Component, Document } from "../shared/types";
import { buttonData } from "./button.ts";
import { recordableKey } from "./buttonKeys.ts";

interface Props {
  active: boolean;
  container: RefObject<HTMLElement | null>;
  doc: Document;
  circuit: Circuit;
  onPress: (component: Component, pointerId?: number) => (() => void) | void;
  onRelease: () => void;
}

/** One physical source owns one release callback. The simulation combines
 * simultaneous sources on the same button, including the inspector. */
export function useButtonInput({
  active,
  container,
  doc,
  circuit,
  onPress,
  onRelease,
}: Props) {
  const bindings = useMemo(() => {
    const keys = new Map<string, Component | null>();
    if (active) {
      for (const part of circuit.components) {
        const key = buttonData(doc, part)?.key;
        if (!key) continue;
        // A file edited elsewhere can contain duplicate bindings. Never
        // choose a target by component order or drive both by accident.
        keys.set(key, keys.has(key) ? null : part);
      }
    }
    return keys;
  }, [active, circuit, doc]);

  type Source = string | number; // KeyboardEvent.code or PointerEvent.pointerId
  const held = useRef(new Map<Source, { id: string; release: () => void }>());
  const [pressed, setPressed] = useState(() => new Set<string>());
  const publish = () =>
    setPressed(new Set([...held.current.values()].map(({ id }) => id)));
  const down = (part: Component, source: Source) => {
    if (!active || held.current.has(source)) return;
    const release = onPress(
      part,
      typeof source === "number" ? source : undefined,
    );
    held.current.set(source, { id: part.id, release: release || onRelease });
    publish();
  };
  const up = (source: Source) => {
    const press = held.current.get(source);
    if (!press) return;
    held.current.delete(source);
    press.release();
    publish();
  };
  const cancel = () => {
    if (!held.current.size) return;
    for (const press of held.current.values()) press.release();
    held.current.clear();
    publish();
  };

  const keyDown = (event: KeyboardEvent) => {
    const canvas = container.current;
    const part = bindings.get(event.code);
    if (
      !part ||
      event.defaultPrevented ||
      !recordableKey(event) ||
      !canvas?.isConnected ||
      (event.target !== canvas && event.target !== document.body) ||
      canvas.closest(
        '[hidden],[inert],[aria-hidden="true"],.circuit-pane[data-active="false"]',
      ) ||
      document.querySelector('dialog[open],[aria-modal="true"]')
    )
      return false;
    // Reserve a bound Space before canvas panning and a bound letter
    // before workbench shortcuts, including the OS repeat events.
    event.preventDefault();
    if (!event.repeat) down(part, event.code);
    return true;
  };
  const fromBody = useEffectEvent((event: KeyboardEvent) => {
    if (event.target === document.body) keyDown(event);
  });
  useLayoutEffect(() => {
    if (!active) return;
    const listeners = new window.AbortController();
    const options = { signal: listeners.signal, capture: true };
    // Canvas keydown gets first choice of Space/Enter for a focused native
    // button. The body has no canvas handler after e.g. a menu closes.
    window.addEventListener("keydown", fromBody, options);
    window.addEventListener("keyup", (e) => up(e.code), options);
    const pointerUp = (e: PointerEvent) => up(e.pointerId);
    window.addEventListener("pointerup", pointerUp, options);
    window.addEventListener("pointercancel", pointerUp, options);
    window.addEventListener("lostpointercapture", pointerUp, options);
    window.addEventListener("blur", cancel, { signal: listeners.signal });
    document.addEventListener("visibilitychange", cancel, options);
    document.addEventListener(
      "focusin",
      (e) => {
        if (e.target !== container.current) cancel();
      },
      options,
    );
    return () => {
      listeners.abort();
      cancel();
    };
  }, [active, container, doc.id, doc.revision, doc.path, circuit.name]);

  return { pressed, keyDown, pointerDown: down, cancel };
}
