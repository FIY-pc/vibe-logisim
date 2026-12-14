import { fieldHistory } from "../shared/fieldHistory";
import { isComposing } from "../shared/shortcuts";
import { Search, X } from "lucide-react";
import { useEditor, useSettings } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Filters the active document, without navigating on every keystroke. */
export function CircuitSearch() {
  const { stores, actions } = useWorkbench();
  const filter = useEditor((state) => state.circuitSearch);
  const shortcuts = useSettings((state) => state.labels);
  const { setCircuitSearch, circuitSearchInput } = stores.editor.getState();
  return (
    <div className="circuit-search">
      <Search size={14} aria-hidden />
      <input
        {...fieldHistory}
        ref={circuitSearchInput}
        aria-label="查找电路"
        placeholder="查找电路"
        value={filter}
        onChange={(e) => setCircuitSearch(e.target.value)}
        onKeyDown={(e) => {
          if (isComposing(e.nativeEvent)) return;
          if (e.key === "Escape") {
            e.preventDefault();
            if (filter) setCircuitSearch("");
            else actions.editor.focusCanvas();
            return;
          }
          if (!["ArrowUp", "ArrowDown", "Enter"].includes(e.key)) return;
          e.preventDefault();
          const list = e.currentTarget.closest(".rail-navigation");
          if (!list) return;
          const rows = [
            ...list.querySelectorAll<HTMLButtonElement>("[data-circuit-name]"),
          ];
          const query = filter.trim().toLowerCase();
          if (e.key === "Enter" && query) {
            const match =
              rows.find(
                (row) => row.dataset.circuitName?.toLowerCase() === query,
              ) ?? rows[0];
            match?.click();
          } else if (e.key !== "Enter")
            rows.at(e.key === "ArrowDown" ? 0 : -1)?.focus();
        }}
      />
      {filter ? (
        <button
          aria-label="清除电路搜索"
          onClick={() => {
            setCircuitSearch("");
            circuitSearchInput.current?.focus();
          }}
        >
          <X size={14} />
        </button>
      ) : (
        <kbd>{shortcuts.circuitSearch}</kbd>
      )}
    </div>
  );
}
