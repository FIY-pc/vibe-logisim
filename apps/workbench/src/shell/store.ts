import type { RefCallback } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { field, type Update } from "../shared/setter";

/** Panel sizes and section states of the workspace frame, persisted across launches. */
export const layoutDefaults = {
  rail: 260,
  review: 400,
  resourceOrder: ["circuits", "components", "files"] as ResourceTab[],
  docked: null as ResourceTab | null,
  navigationHeight: 0.45,
  inspectorHeight: 0.46,
  inspectorCollapsed: false,
};
export type Layout = typeof layoutDefaults;
export type Side = "rail" | "review";
export const layoutLimits = { rail: [224, 420], review: [320, 820] };
const layoutKey = "vibe.workspace.layout";

function savedLayout(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(layoutKey) || "null");
    if (!saved) return { ...layoutDefaults };
    const positive = (value: unknown, fallback: number) =>
      Number.isFinite(Number(value)) && Number(value) > 0
        ? Number(value)
        : fallback;
    const fraction = (value: number, fallback: number) =>
      Number.isFinite(value) && value > 0 && value < 1 ? value : fallback;
    return {
      rail: positive(saved.rail, layoutDefaults.rail),
      review: positive(saved.review, layoutDefaults.review),
      resourceOrder:
        Array.isArray(saved.resourceOrder) &&
        saved.resourceOrder.length === layoutDefaults.resourceOrder.length &&
        layoutDefaults.resourceOrder.every((id) =>
          saved.resourceOrder.includes(id),
        )
          ? saved.resourceOrder
          : layoutDefaults.resourceOrder,
      docked: layoutDefaults.resourceOrder.includes(saved.docked)
        ? saved.docked
        : saved.splitNavigation === true
          ? "circuits"
          : null,
      navigationHeight: fraction(
        saved.navigationHeight ??
          saved.navigatorShare / (saved.fileShare + saved.navigatorShare),
        layoutDefaults.navigationHeight,
      ),
      inspectorHeight: fraction(
        saved.inspectorHeight ?? 1 - saved.fileShare - saved.navigatorShare,
        layoutDefaults.inspectorHeight,
      ),
      inspectorCollapsed: saved.inspectorCollapsed === true,
    };
  } catch {
    return { ...layoutDefaults };
  }
}

export type ReviewTab = "chat" | "connections" | "changes" | "peripherals";
export type ResourceTab = "circuits" | "components" | "files";

export interface ShellState {
  layout: Layout;
  /** Narrow windows show the rail and the review panel as drawers. */
  narrow: boolean;
  /** Which side panels are shown in a wide window. */
  visible: Record<Side, boolean>;
  /** The open drawer in a narrow window. */
  drawer: Side | null;
  /** The review panel's tab. */
  right: ReviewTab;
  /** A connected artwork can suggest a start speed and take keyboard focus
   * when the shared clock starts. Only valid while that artwork is open. */
  panelClock?: {
    runId: string;
    frequency?: number;
    focusKeys?: () => void;
    busy: boolean;
  };
  panelRequest?: {
    documentId: string;
    revision: string;
    root: string;
    display?: string;
    add?: string[];
  };
  /** The rail's resource tab. */
  resourceTab: ResourceTab | null;
  /** Host operations awaiting acknowledgement; see `busy`. */
  pending: number;
  setLayout(layout: Update<Layout>): void;
  setSide(side: Side, shown: Update<boolean>): void;
  closeDrawers(): void;
  revealFiles(): void;
  revealNavigator(): void;
  revealInspector(): void;
  /** Ref for the workspace element: measures it while mounted. */
  workspaceRef: RefCallback<HTMLDivElement>;
  setRight(right: Update<ReviewTab>): void;
  setResourceTab(tab: ResourceTab | null): void;
  /** Runs a host operation while counting it in `pending`, which disables
   * conflicting controls and guards page unload. */
  busy<T>(action: () => Promise<T>): Promise<T>;
}

export const showExplorer = (state: ShellState) =>
  state.narrow ? state.drawer === "rail" : state.visible.rail;
export const showRight = (state: ShellState) =>
  state.narrow ? state.drawer === "review" : state.visible.review;

export function createShellStore() {
  return createStore<ShellState>()((set, get) => {
    const measure = () => {
      const narrow = window.innerWidth <= 1000;
      if (narrow === get().narrow) return;
      // A field that is still being edited must stay visible across the
      // breakpoint. Otherwise use the existing wide layout or no drawer.
      const field = document.activeElement?.closest(
        'input,textarea,select,[contenteditable="true"],[role="combobox"]',
      );
      const side = field?.closest("#workspace-projects")
        ? "rail"
        : field?.closest("#workspace-review")
          ? "review"
          : null;
      set((state) => ({
        narrow,
        drawer: narrow ? side : null,
        visible:
          !narrow && side ? { ...state.visible, [side]: true } : state.visible,
      }));
    };
    return {
      layout: savedLayout(),
      narrow: window.innerWidth <= 1000,
      visible: { rail: true, review: false },
      drawer: null,
      right: "chat",
      resourceTab: null,
      pending: 0,
      setLayout: field(set, "layout"),
      setSide: (side, shown) => {
        // A shortcut can arrive after the viewport changes, before "resize".
        if (window.innerWidth <= 1000 !== get().narrow) measure();
        const state = get();
        const open = side === "rail" ? showExplorer(state) : showRight(state);
        const value = typeof shown === "function" ? shown(open) : shown;
        if (state.narrow)
          set({
            drawer: value ? side : state.drawer === side ? null : state.drawer,
          });
        else set({ visible: { ...state.visible, [side]: value } });
      },
      closeDrawers: () => set({ drawer: null }),
      revealFiles: () => get().setSide("rail", true),
      revealNavigator: () => {
        if (get().layout.docked !== "circuits")
          set({ resourceTab: "circuits" });
        get().setSide("rail", true);
      },
      revealInspector: () => {
        get().setLayout((old) => ({ ...old, inspectorCollapsed: false }));
        get().setSide("rail", true);
      },
      workspaceRef: (node) => {
        if (!node) return;
        const resize = measure;
        window.addEventListener("resize", resize);
        resize();
        return () => {
          window.removeEventListener("resize", resize);
        };
      },
      setRight: field(set, "right"),
      setResourceTab: (resourceTab) => set({ resourceTab }),
      busy: async <T>(action: () => Promise<T>) => {
        set((state) => ({ pending: state.pending + 1 }));
        try {
          return await action();
        } finally {
          set((state) => ({ pending: state.pending - 1 }));
        }
      },
    };
  });
}

/** Writes the layout now and after every change; returns the unsubscribe. */
export function persistLayout(shell: StoreApi<ShellState>) {
  const write = (layout: Layout) => {
    try {
      localStorage.setItem(layoutKey, JSON.stringify(layout));
    } catch {}
  };
  write(shell.getState().layout);
  return shell.subscribe((state, previous) => {
    if (state.layout !== previous.layout) write(state.layout);
  });
}
