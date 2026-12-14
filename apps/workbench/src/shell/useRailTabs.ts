import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { WorkspaceLayout } from "./WorkspaceLayout";
import type { ResourceTab } from "./store";

export const resourceTitles: Record<ResourceTab, string> = {
  circuits: "电路",
  components: "元件",
  files: "文件",
};

type Drop = { below: true } | { before: ResourceTab | null };
type Drag = {
  pointer: number;
  tab: ResourceTab;
  previous: ResourceTab;
  x: number;
  y: number;
};

function dropAt(root: HTMLElement, x: number, y: number): Drop | null {
  const bounds = root.getBoundingClientRect();
  if (
    x < bounds.left ||
    x > bounds.right ||
    y < bounds.top ||
    y > bounds.bottom
  )
    return null;
  if (y >= bounds.top + bounds.height * 0.53) return { below: true };
  const tabs = root.querySelectorAll<HTMLElement>(
    ".resource-tabs [data-rail-tab]",
  );
  for (const tab of tabs) {
    const rect = tab.getBoundingClientRect();
    if (x < rect.left + rect.width / 2)
      return { before: tab.dataset.railTab as ResourceTab };
  }
  return { before: null };
}

/** The active page stays in the upper group. The lower group can hold any one
 * resource, including the one that used to be pinned by the legacy setting. */
export function useRailTabs(
  layout: WorkspaceLayout,
  active: ResourceTab,
  select: (tab: ResourceTab) => void,
  enabled: boolean,
) {
  const { resourceOrder: order, docked } = layout.layout;
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  function move(tab: ResourceTab, target: Drop, previous: ResourceTab) {
    if ("below" in target) {
      if (tab === docked) return;
      layout.setLayout((old) => ({ ...old, docked: tab }));
      select(
        previous !== tab
          ? previous
          : (docked ?? order.find((id) => id !== tab)!),
      );
    } else {
      const resourceOrder = order.filter((id) => id !== tab);
      if (target.before === tab) return;
      resourceOrder.splice(
        target.before
          ? resourceOrder.indexOf(target.before)
          : resourceOrder.length,
        0,
        tab,
      );
      layout.setLayout((old) => ({
        ...old,
        resourceOrder,
        docked: tab === docked ? null : docked,
      }));
      select(tab);
    }
  }
  function cancel() {
    drag.current = null;
    setDrop(null);
  }
  function handle(tab: ResourceTab) {
    return {
      "data-rail-tab": tab,
      "data-tip": !enabled
        ? undefined
        : tab === docked
          ? "拖回标签栏 · Alt+↑"
          : "拖动排序，或拖到下方分栏 · Alt+↓",
      onPointerDown(e: PointerEvent<HTMLElement>) {
        if (!enabled || e.button !== 0 || !e.isPrimary) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          pointer: e.pointerId,
          tab,
          previous: active,
          x: e.clientX,
          y: e.clientY,
        };
      },
      onKeyDown(e: KeyboardEvent<HTMLElement>) {
        if (!enabled || !e.altKey) return;
        const visible = order.filter((id) => id !== docked);
        const index = visible.indexOf(tab);
        let target: Drop;
        if (e.key === "ArrowDown" && tab !== docked) target = { below: true };
        else if (e.key === "ArrowUp" && tab === docked)
          target = { before: null };
        else if (e.key === "ArrowLeft" && index > 0)
          target = { before: visible[index - 1] };
        else if (
          e.key === "ArrowRight" &&
          index >= 0 &&
          index + 1 < visible.length
        )
          target = { before: visible[index + 2] ?? null };
        else return;
        e.preventDefault();
        e.stopPropagation();
        const root = e.currentTarget.closest(".rail-resources");
        move(tab, target, active);
        requestAnimationFrame(() =>
          root?.querySelector<HTMLElement>(`[data-rail-tab="${tab}"]`)?.focus(),
        );
      },
    };
  }
  return {
    handle,
    drop,
    merge: (id: ResourceTab) => move(id, { before: null }, active),
    events: {
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const source = drag.current;
        if (
          !source ||
          source.pointer !== e.pointerId ||
          Math.hypot(e.clientX - source.x, e.clientY - source.y) < 5
        )
          return;
        const target = dropAt(e.currentTarget, e.clientX, e.clientY);
        setDrop(target);
      },
      onPointerUp(e: PointerEvent<HTMLDivElement>) {
        const source = drag.current;
        if (!source || source.pointer !== e.pointerId) return;
        const target = dropAt(e.currentTarget, e.clientX, e.clientY);
        cancel();
        if (
          enabled &&
          target &&
          Math.hypot(e.clientX - source.x, e.clientY - source.y) >= 5
        )
          move(source.tab, target, source.previous);
      },
      onLostPointerCapture: cancel,
      onPointerCancel: cancel,
      onKeyDownCapture(e: KeyboardEvent) {
        if (e.key === "Escape" && drag.current) {
          e.stopPropagation();
          cancel();
        }
      },
    },
  };
}
