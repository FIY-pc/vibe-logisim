import { createStore } from "zustand/vanilla";
import { invoke } from "@tauri-apps/api/core";
import type { LogicDraft } from "../../../../sdk/typescript/index.ts";
import {
  bindingLabel,
  defaultBindings,
  loadBindings,
  type Bindings,
} from "./shortcuts";
import { type Update } from "./setter";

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

export type CodexConnection = "off" | "connected" | "outdated" | "elsewhere";
export function hasCodexAccess(value?: CodexConnection) {
  return value === "connected" || value === "outdated";
}
export interface SettingsState {
  codexConnection?: CodexConnection;
  codexGeneration: number;
  codexBusy: boolean;
  codexError: string;
  refreshCodexConnection(): Promise<void>;
  setCodexAccess(enabled: boolean): Promise<void>;
  accelerateCanvas: boolean;
  setCanvasAcceleration(enabled: boolean): void;
  gates: GateOptions;
  saveGates(gates: GateOptions): void;
  /** Keyboard shortcut bindings, persisted in localStorage `vibe.shortcuts`. */
  bindings: Bindings;
  /** Display labels for `bindings`, by shortcut id. */
  labels: Record<string, string>;
  /** Whether the settings dialog is open. */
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
  // The title bar follows changes made in other windows. The assistant
  // settings can close mid-request, so the window owns pending access changes.
  let check = 0;
  const store = createStore<SettingsState>()((set, get) => ({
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
    codexGeneration: 0,
    codexBusy: false,
    codexError: "",
    async refreshCodexConnection() {
      if (!get().codexBusy) await refresh();
    },
    async setCodexAccess(enabled) {
      const { codexBusy, codexConnection } = get();
      if (codexBusy || !codexConnection) return;
      check++;
      set({ codexBusy: true, codexError: "" });
      try {
        const updated = await invoke<CodexConnection>("codex_connection", {
          enabled,
          switchInstallation: enabled && codexConnection === "elsewhere",
        });
        publish(updated);
      } catch (error) {
        // Revocation may succeed even when removing the files fails.
        await refresh(String(error));
      } finally {
        set({ codexBusy: false });
      }
    },
    setOpen: (value) =>
      set((state) => ({
        open: typeof value === "function" ? value(state.open) : value,
      })),
    saveBindings: (next) => {
      localStorage.setItem("vibe.shortcuts", JSON.stringify(next));
      set({ bindings: next, labels: labelsFor(next) });
    },
  }));
  function publish(codexConnection: CodexConnection, codexError = "") {
    store.setState((s) => ({
      codexConnection,
      codexError,
      codexGeneration:
        s.codexGeneration +
        Number(
          hasCodexAccess(s.codexConnection) && !hasCodexAccess(codexConnection),
        ),
    }));
  }
  async function refresh(message = "") {
    const id = ++check;
    try {
      const status = await invoke<CodexConnection>("codex_connection");
      if (id === check) publish(status, message);
    } catch (error) {
      if (id === check) store.setState({ codexError: String(error) });
    }
  }
  return store;
}
