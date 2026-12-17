import { Image as ImageIcon, Monitor, Mouse } from "lucide-react";
import { fieldHistory } from "../shared/fieldHistory";
import { isComposing } from "../shared/shortcuts";
import {
  Children,
  Fragment,
  useRef,
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Search, X } from "lucide-react";
import type { CatalogGroup, CatalogTool } from "../shared/types";
import { fullText, tip } from "../shared/Tooltips";
import { usePartButton, type PartDrag } from "./usePartDrop";
import { paletteKey } from "./palette";

// The native palette supplies just the input icon. Show the terminal on
// the connection side of each preset, as it first appears on the canvas.
export function PinIcon({ output }: { output: boolean }) {
  return (
    <svg aria-hidden="true" width="22" height="22" viewBox="0 0 22 22">
      <path
        d={output ? "M5 11 8 5H12a6 6 0 0 1 0 12H8Z" : "M4 5H14L17 11 14 17H4Z"}
        stroke="var(--text)"
        fill="var(--green-9)"
      />
      <circle cx={output ? 5 : 17} cy="11" r="1.7" fill="var(--text)" />
      <path
        d={output ? "M10 10l2-2v6" : "M8 10l2-2v6"}
        fill="none"
        stroke="white"
        strokeWidth="1.5"
      />
    </svg>
  );
}

export function ComponentPalette({
  catalog,
  scope,
  onBeginSearch,
  additions,
  ttl,
  search,
  onSearch,
  inputRef,
  shortcut,
  place,
  dragTarget,
  onExit,
  onSelect,
}: {
  catalog: CatalogGroup[];
  scope?: string;
  onBeginSearch?: () => void;
  additions?: ReactNode;
  ttl?: {
    loading: boolean;
    error?: string;
    load: () => void;
    group?: CatalogGroup;
  };
  search: string;
  onSearch: (s: string) => void;
  inputRef: RefObject<HTMLInputElement | null>;
  shortcut: string;
  place: CatalogTool | null;
  dragTarget?: PartDrag;
  onExit?: () => void;
  onSelect: (t: CatalogTool) => void;
}) {
  // The catalog briefly disappears when the document learns a new library
  // or the list of legal subcircuits changes. Keep the browsed group open.
  const partButton = usePartButton(dragTarget);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const groupKey = (g: CatalogGroup) =>
    JSON.stringify([g.section, g.builtin, g.builtin ? g.label : g.id]);
  const deferred = useRef<{ query: string; scope?: string } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const query = search.trim().toLowerCase();
  const active = paletteKey(place);
  const groups = catalog
    .map((group) => ({
      ...group,
      tools: !query
        ? group.tools
        : group.tools.filter((t) =>
            [
              group.label,
              t.name,
              t.label,
              t.nativeLabel,
              t.keywords,
              t.pinRole && `${t.pinRole} pin`,
            ].some((value) => value?.toLowerCase().includes(query)),
          ),
    }))
    .filter(
      (group) =>
        group.tools.length ||
        (group.builtin === "TTL" &&
          ttl &&
          !ttl.group &&
          (!query || ttl.error || /^(74|ttl)/.test(query))),
    );
  // A native alias should not double every hit in a component search.
  if (query) {
    const names = new Set(
      groups.filter((g) => !g.section).flatMap((g) => g.tools.map(paletteKey)),
    );
    const shortcuts = groups.findIndex(
      (g) => g.section === "extension" && !g.builtin,
    );
    if (shortcuts >= 0) {
      const group = groups[shortcuts];
      group.tools = group.tools.filter((t) => !names.has(paletteKey(t)));
      if (!group.tools.length) groups.splice(shortcuts, 1);
    }
  }
  const available = groups.flatMap((g) => g.tools).filter((t) => !t.disabled);
  // A failed lookup must not silently fall back to an external factory
  // with the same number. Explicit clicks on it are still allowed.
  const waitForTtl = (ttl?.loading || !!ttl?.error) && /^(74|ttl)/.test(query);
  const match =
    available.find(
      (t) => t.builtin === "TTL" && t.name.toLowerCase() === query,
    ) ??
    available.find((t) =>
      [t.label, t.name].some((n) => n.toLowerCase() === query),
    ) ??
    available[0];

  const buttons = () => [
    ...(list.current?.querySelectorAll<HTMLButtonElement>(
      "details[open] button:not(:disabled)",
    ) ?? []),
  ];
  const choose = (tool: CatalogTool) => {
    deferred.current = null;
    onSelect(tool);
  };
  useEffect(() => {
    if (!deferred.current) return;
    if (
      deferred.current.query !== query ||
      deferred.current.scope !== scope ||
      document.activeElement !== inputRef.current
    ) {
      deferred.current = null;
    } else if (match && !waitForTtl) choose(match);
    else if (!ttl?.loading) deferred.current = null;
  }, [query, match, ttl?.loading, scope, waitForTtl]);
  return (
    <>
      <div className="palette-search">
        <Search size={15} aria-hidden />
        <input
          {...fieldHistory}
          ref={inputRef}
          onFocus={onBeginSearch}
          value={search}
          onChange={(e) => {
            deferred.current = null;
            onSearch(e.target.value);
          }}
          onBlur={() => {
            deferred.current = null;
          }}
          placeholder="搜索元件或型号"
          aria-label="搜索元件"
          onKeyDown={(e) => {
            if (isComposing(e.nativeEvent)) return;
            if (e.key === "Escape") {
              e.preventDefault();
              if (search) onSearch("");
              else onExit?.();
            } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              buttons()
                .at(e.key === "ArrowDown" ? 0 : -1)
                ?.focus();
            } else if (e.key === "Enter" && query) {
              e.preventDefault();
              if (match && !waitForTtl) choose(match);
              else if (ttl?.loading) deferred.current = { query, scope };
            }
          }}
        />
        {search ? (
          <button
            aria-label="清除元件搜索"
            onClick={() => {
              onSearch("");
              inputRef.current?.focus();
            }}
          >
            <X size={14} />
          </button>
        ) : shortcut ? (
          <kbd>{shortcut}</kbd>
        ) : null}
      </div>
      <div
        className="palette"
        ref={list}
        onKeyDown={(e) => {
          if (
            isComposing(e.nativeEvent) ||
            !(e.target instanceof HTMLButtonElement)
          )
            return;
          const rows = buttons();
          const at = rows.indexOf(e.target);
          if (at < 0) return;
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            (
              rows[at + (e.key === "ArrowUp" ? -1 : 1)] ?? inputRef.current
            )?.focus();
          } else if (e.key === "Escape") {
            e.preventDefault();
            inputRef.current?.focus();
          }
        }}
      >
        {groups.map((group, i) => (
          <Fragment key={JSON.stringify([groupKey(group), query])}>
            {group.section === "extension" &&
              groups[i - 1]?.section !== "extension" && (
                <div className="palette-section">扩展元件</div>
              )}
            {group.section === "project" &&
              i > 0 &&
              groups[i - 1]?.section !== "project" && (
                <div className="palette-section" role="separator" />
              )}
            <details
              open={!!query || expanded.has(groupKey(group))}
              onToggle={(e) => {
                if (query) return;
                const id = groupKey(group);
                const open = e.currentTarget.open;
                setExpanded((previous) => {
                  if (previous.has(id) === open) return previous;
                  const updated = new Set(previous);
                  if (open) updated.add(id);
                  else updated.delete(id);
                  return updated;
                });
                if (
                  e.currentTarget.open &&
                  group.builtin === "TTL" &&
                  !ttl?.error
                )
                  ttl?.load();
              }}
            >
              <summary>
                {group.label}
                {!!group.tools.length && (
                  <span className="group-count">{group.tools.length}</span>
                )}
              </summary>
              {group.builtin === "TTL" && ttl?.loading && (
                <p role="status" className="quiet-empty">
                  正在读取型号…
                </p>
              )}
              {group.builtin === "TTL" && ttl?.error && (
                <div className="palette-error" role="alert">
                  {ttl.error}
                  <button onClick={ttl.load}>重新读取</button>
                </div>
              )}
              {group.tools.map((t) => (
                <button
                  key={paletteKey(t)}
                  disabled={Boolean(t.disabled)}
                  {...(t.disabled ? tip(t.disabled) : fullText(t.label))}
                  aria-label={t.label}
                  aria-pressed={active === paletteKey(t)}
                  className={active === paletteKey(t) ? "selected" : ""}
                  {...partButton(t, () => choose(t))}
                >
                  {t.mouse ? (
                    <Mouse size={16} />
                  ) : t.display ? (
                    <Monitor size={16} />
                  ) : t.picture ? (
                    <ImageIcon size={16} />
                  ) : t.pinRole ? (
                    <PinIcon output={t.pinRole === "output"} />
                  ) : (
                    t.icon && <img src={t.icon} draggable={false} alt="" />
                  )}
                  <span>{t.label}</span>
                </button>
              ))}
            </details>
          </Fragment>
        ))}
        {query &&
          catalog.length > 0 &&
          groups.length === 0 &&
          !Children.count(additions) && (
            <p className="quiet-empty" role="status">
              {ttl?.loading ? "正在搜索…" : "找不到匹配的元件"}
            </p>
          )}
        {additions}
      </div>
    </>
  );
}
