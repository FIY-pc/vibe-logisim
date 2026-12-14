import { isComposing } from "../shared/shortcuts";
import { IconButton, Button, TextField } from "../design/ui";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, RefreshCw, X } from "lucide-react";
import { tip } from "../shared/Tooltips";
import type { MemoryPage } from "../generated/MemoryPage";
import type { Document, Component } from "../shared/types";

const hex = (value: number, bits = 1) =>
  value
    .toString(16)
    .toUpperCase()
    .padStart(Math.ceil(bits / 4), "0");
/** The words a page shows, as the released version showed them. */
const PAGE = 64;

/** One word written through the page's own storage: a RAM's through the run,
 * a ROM's as a document edit. `expected` is the word the page showed, so a
 * word the run changed since is not overwritten. */
export interface MemoryWrite {
  offset: number;
  address: number;
  expected: string;
  value: string;
}

export function MemoryPanel({
  doc,
  circuit,
  component,
  live,
  page,
  state,
  ticks,
  designSaved,
  start,
  readPage,
  writePage,
  automatic,
  runId,
  onClose,
}: {
  doc: Document;
  circuit: string;
  component: Component;
  /** The run this memory belongs to is running this circuit. */
  live: boolean;
  /** The run's page for this component, as frames deliver it. */
  page: MemoryPage | null;
  /** The run clock, for a RAM page. */
  state: string;
  ticks: number | undefined;
  /** The document has no unsaved edits. */
  designSaved: boolean;
  start: () => Promise<boolean>;
  readPage: (offset: number) => Promise<MemoryPage | null>;
  writePage: (write: MemoryWrite) => Promise<boolean>;
  automatic: boolean;
  runId?: number;
  onClose: () => void;
}) {
  const [rom, setRom] = useState<{ scope: string; page: MemoryPage } | null>(
      null,
    ),
    [offset, setOffset] = useState(0),
    [address, setAddress] = useState("0"),
    [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const epoch = useRef(0);
  const grid = useRef<HTMLDivElement>(null);
  // The words the page last showed, to mark the ones a frame changed.
  const previous = useRef(new Map<number, number>());
  const ram = component.name === "RAM";
  const scope = JSON.stringify([
    doc.id,
    doc.revision,
    circuit,
    component.id,
    ram ? runId : "rom",
  ]);
  // A run's page is live: frames replace it while the panel shows the same
  // page. A ROM's page is read on request and kept here.
  const shown = ram
    ? live && page?.offset === offset
      ? page
      : null
    : rom?.scope === scope
      ? rom.page
      : null;
  // A word a frame changed since the page was last drawn is highlighted, as
  // in the released version; the map is updated once this render is drawn.
  const changed = new Set<number>();
  if (shown) {
    let moved = false;
    for (const [index, word] of shown.words.entries()) {
      const at = shown.offset + index;
      const before = previous.current.get(at);
      if (before !== word) {
        if (before !== undefined) changed.add(at);
        previous.current.set(at, word);
        moved = true;
      }
    }
    if (!moved && previous.current.size !== shown.words.length)
      previous.current = new Map(
        shown.words.map((word, index) => [shown.offset + index, word]),
      );
  }
  // A new page starts without highlights.
  useEffect(() => {
    previous.current = new Map();
  }, [scope, offset, ram && live]);
  const read = async (at: number) => {
    const requested = epoch.current;
    const result = await readPage(at);
    if (requested !== epoch.current) return;
    if (
      !result ||
      result.offset !== at ||
      result.componentId !== component.id ||
      result.storage !== (ram ? "runtime" : "design")
    )
      throw new Error("未能读取该地址，请检查地址范围和仿真状态。");
    if (!ram) setRom({ page: result, scope });
    setOffset(at);
    setAddress(hex(at));
    if (at !== offset && grid.current) grid.current.scrollTop = 0;
  };
  const runAction = async (action: () => Promise<unknown>) => {
    const requested = epoch.current;
    setPending(true);
    setError("");
    try {
      await action();
      return true;
    } catch (e) {
      if (requested === epoch.current)
        setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      if (requested === epoch.current) setPending(false);
    }
  };
  useEffect(() => {
    epoch.current++;
    setRom(null);
    setError("");
    setPending(false);
    if (!ram || live) void runAction(() => read(offset));
    return () => {
      epoch.current++;
    };
  }, [scope, ram && live]);
  const write = (at: number, word: number, value: string) =>
    runAction(async () => {
      if (!shown || shown.words[at - shown.offset] !== word)
        throw new Error(`地址 ${hex(at)} 的内容已变化，请刷新后再编辑。`);
      if (
        !/^[\da-f]+$/i.test(value) ||
        BigInt("0x" + value) >= 1n << BigInt(shown.dataBits)
      )
        throw new Error(
          `地址 ${hex(at, shown.addressBits)} 只能写入 ${hex(0, shown.dataBits)} 到 ${hex(2 ** shown.dataBits - 1, shown.dataBits)} 之间的十六进制数`,
        );
      if (BigInt("0x" + value) === BigInt(word)) return;
      const written = await writePage({
        offset,
        address: at,
        expected: hex(word, shown.dataBits),
        value: value.toUpperCase(),
      });
      if (ram) {
        if (!written)
          throw new Error("写入未成功；若内容已变化，请刷新后再编辑。");
      } else if (!written) throw new Error("ROM 写入未成功，工程未改变。");
    });
  const stateLine = !ram
    ? !designSaved
      ? "未保存"
      : automatic
        ? "自动保存"
        : "手动保存"
    : live
      ? `${state} · ${ticks ?? "—"} tick`
      : "尚未运行";
  return (
    <section className="memory-panel" aria-label="存储器内容">
      <header>
        <strong
          data-tip={`${circuit} › ${component.attributes.label || component.name}`}
        >
          {circuit} › {component.attributes.label || component.name}
        </strong>
        <span className="muted">
          {component.attributes.label && `${component.name} · `}
          {ram ? "仅本次仿真" : "写入工程"}
        </span>
        <span className="muted memory-state">{stateLine}</span>
        <IconButton
          aria-label="关闭存储器"
          {...tip("关闭")}
          onClick={(event) => {
            // Keyboard focus moves on to the canvas instead of leaving with the panel.
            event.currentTarget
              .closest("main")
              ?.querySelector<HTMLElement>(".canvas:not([data-background])")
              ?.focus({ preventScroll: true });
            onClose();
          }}
        >
          <X size={15} />
        </IconButton>
      </header>
      {ram && !live ? (
        <div className="memory-empty">
          <p>RAM 内容属于运行实例。</p>
          <Button
            variant="ghost"
            color="gray"
            className="small-button"
            disabled={pending}
            onClick={() => void runAction(start)}
          >
            启动此电路的仿真
          </Button>
        </div>
      ) : (
        <>
          <div className="memory-navigation">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const at = /^(0x)?[\da-f]+$/i.test(address.trim())
                  ? parseInt(address.trim().replace(/^0x/i, ""), 16)
                  : NaN;
                void runAction(() =>
                  Number.isSafeInteger(at) &&
                  at >= 0 &&
                  at < (shown?.length ?? 2 ** 32)
                    ? read(at)
                    : Promise.reject(new Error("地址超出存储器范围")),
                );
              }}
            >
              <label>
                地址 (HEX){" "}
                <TextField.Root
                  aria-label="跳转到字地址（十六进制）"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  disabled={pending}
                />
              </label>
            </form>
            {shown && (
              <span className="muted">
                {shown.length.toLocaleString()} 字 × {shown.dataBits} bit
              </span>
            )}
            <IconButton
              aria-label="上一页地址"
              {...tip("上一页")}
              disabled={pending || !offset}
              onClick={() =>
                void runAction(() => read(Math.max(0, offset - PAGE)))
              }
            >
              <ChevronLeft size={15} />
            </IconButton>
            <IconButton
              aria-label="下一页地址"
              {...tip("下一页")}
              disabled={pending || !shown || offset + PAGE >= shown.length}
              onClick={() => void runAction(() => read(offset + PAGE))}
            >
              <ChevronRight size={15} />
            </IconButton>
            <IconButton
              aria-label="刷新存储器"
              {...tip("重新读取")}
              disabled={pending}
              onClick={() => void runAction(() => read(offset))}
            >
              <RefreshCw size={14} />
            </IconButton>
            {pending && (
              <span className="spinner" aria-label="正在读取存储器" />
            )}
            <span className="memory-hint">
              {ram
                ? "Enter 写入仿真"
                : automatic
                  ? "Enter 写入文件"
                  : "Enter 修改工程"}{" "}
              · Esc 取消
            </span>
          </div>
          <div
            className="memory-grid"
            ref={grid}
            data-wide={
              !!shown && (shown.dataBits > 16 || shown.addressBits > 16)
            }
          >
            {shown?.words.map((word, index) => (
              <MemoryWord
                key={`${scope}:${shown.offset + index}`}
                address={shown.offset + index}
                value={word}
                bits={shown.dataBits}
                addressBits={shown.addressBits}
                changed={changed.has(shown.offset + index)}
                disabled={pending}
                write={write}
              />
            ))}
          </div>
        </>
      )}
      {error && (
        <p className="dialog-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function MemoryWord({
  address,
  value,
  bits,
  addressBits,
  changed,
  disabled,
  write,
}: {
  address: number;
  value: number;
  bits: number;
  addressBits: number;
  /** A frame changed the word since the page was drawn. */
  changed: boolean;
  disabled: boolean;
  write: (at: number, word: number, value: string) => Promise<boolean>;
}) {
  const original = useRef(value);
  const current = hex(value, bits);
  const [draft, setDraft] = useState(current),
    [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!editing) setDraft(current);
  }, [current, editing]);
  return (
    <label data-changed={changed || undefined}>
      <code>{hex(address, addressBits)}</code>
      <TextField.Root
        aria-label={`地址 ${hex(address, addressBits)}`}
        value={draft}
        readOnly={disabled}
        onClick={(e) => {
          if (!editing) e.currentTarget.select();
        }}
        spellCheck={false}
        onFocus={(event) => {
          event.currentTarget.select();
          original.current = value;
          setEditing(true);
        }}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          setEditing(false);
          setDraft(current);
        }}
        onKeyDown={(e) => {
          if (disabled || isComposing(e.nativeEvent)) return;
          if (e.key === "Escape") e.currentTarget.blur();
          if (e.key === "Enter") {
            e.preventDefault();
            const input = e.currentTarget;
            void write(
              address,
              original.current,
              draft.replace(/^0x/i, ""),
            ).then((saved) => {
              if (saved) input.blur();
            });
          }
        }}
      />
    </label>
  );
}
