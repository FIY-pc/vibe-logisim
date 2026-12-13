import { createStore } from "zustand/vanilla";
import type { LogicDraft } from "../generated/LogicDraft";
import {
  bindingLabel,
  defaultBindings,
  loadBindings,
  type Bindings,
} from "./shortcuts";
import { field, type Update } from "./setter";

// Only remember constraints explicitly chosen as defaults. Expressions,
// truth tables and circuit names stay with the open editor.
export type GateOptions = Pick<LogicDraft, "twoInputOnly" | "nandOnly">;
export const standardGates: GateOptions = {
  twoInputOnly: false,
  nandOnly: false,
};
const gateKey = "vibe.logic.gates.v1";

function savedGates(): GateOptions {
  try {
    const data = JSON.parse(localStorage.getItem(gateKey) || "null");
    if (
      typeof data?.twoInputOnly === "boolean" &&
      typeof data?.nandOnly === "boolean"
    ) {
      return { twoInputOnly: data.twoInputOnly, nandOnly: data.nandOnly };
    }
  } catch {
    // Storage can be disabled.
  }
  return standardGates;
}

const canvasKey = "vibe.canvas.exactOrigins";
function savedAcceleration() {
  try {
    return localStorage.getItem(canvasKey) !== "1";
  } catch {
    return true;
  }
}

export interface SettingsState {
  accelerateCanvas: boolean;
  setCanvasAcceleration(enabled: boolean): void;
  gates: GateOptions;
  saveGates(gates: GateOptions): void;
  /** Keyboard shortcut bindings, persisted in localStorage `vibe.shortcuts`. */
  bindings: Bindings;
  /** Display labels for `bindings`, by shortcut id. */
  labels: Record<string, string>;
  /** Whether the shortcut settings dialog is open. */
  open: boolean;
  setOpen(open: Update<boolean>): void;
  saveBindings(bindings: Bindings): void;
}

const labelsFor = (bindings: Bindings): Record<string, string> =>
  Object.fromEntries(
    Object.entries(bindings).map(([id, binding]) => [
      id,
      bindingLabel(binding),
    ]),
  );

function savedBindings(): Bindings {
  try {
    return loadBindings(
      JSON.parse(localStorage.getItem("vibe.shortcuts") || "null"),
    );
  } catch {
    return { ...defaultBindings };
  }
}

export function createSettingsStore() {
  const bindings = savedBindings();
  return createStore<SettingsState>()((set) => ({
    accelerateCanvas: savedAcceleration(),
    setCanvasAcceleration: (enabled) => {
      try {
        if (enabled) localStorage.removeItem(canvasKey);
        else localStorage.setItem(canvasKey, "1");
      } catch {
        // A blocked storage area only limits the choice to this window.
      }
      set({ accelerateCanvas: enabled });
    },
    gates: savedGates(),
    saveGates: ({ twoInputOnly, nandOnly }) => {
      const gates = { twoInputOnly, nandOnly };
      if (twoInputOnly || nandOnly)
        localStorage.setItem(gateKey, JSON.stringify(gates));
      else localStorage.removeItem(gateKey);
      set({ gates });
    },
    bindings,
    labels: labelsFor(bindings),
    open: false,
    setOpen: field(set, "open"),
    saveBindings: (next) => {
      localStorage.setItem("vibe.shortcuts", JSON.stringify(next));
      set({ bindings: next, labels: labelsFor(next) });
    },
  }));
}
