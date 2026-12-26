import { MouseSurface, type MouseControl } from "./MouseSurface";
import { useState, useRef } from "react";
import {
  GripHorizontal,
  LocateFixed,
  Undo2,
  Redo2,
  Grid2X2,
  EyeOff,
  Maximize2,
  Minimize2,
} from "lucide-react";
import { IconButton, Button } from "../design/ui";
import type { Component, Document, Point } from "../shared/types";
import type { Peripheral } from "../../../../sdk/typescript/index.ts";
import { canPress, nameOf } from "./parts";
import { LegacyPicture } from "./PictureView";
import { Display } from "./Display";
import { pictureData, isPictureDevice } from "./picture";
import { caption } from "./binding";
import {
  arrange,
  itemWidth,
  itemHeight,
  numberText,
  type Layout,
} from "./viewLayout";

const clamp = (n: number, max: number) =>
  Math.max(0, Math.min(max, Math.round(n)));
const color = (value: string, fallback: string) =>
  /^#[a-f0-9]{6}$/i.test(value) ? value : fallback;

export function Artwork({
  doc,
  mouseViews,
  parts,
  selected,
  panel,
  value,
  change,
  locate,
  pulse,
  toggle,
  disabled,
}: {
  doc: Document;
  mouseViews: Map<string, MouseControl>;
  parts: Component[];
  selected: string[];
  panel: Peripheral;
  value?: Layout;
  change: (next: Layout) => void;
  locate: (id: string) => void;
  pulse: (id: string) => void;
  toggle: (id: string) => void;
  disabled: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [past, undo] = useState<Layout[]>([]),
    [future, redo] = useState<Layout[]>([]);
  const layout = arrange(parts, value);
  const [drag, setDrag] = useState<{
    id: string;
    start: Point;
    at: Point;
    pointer: number;
  }>();
  function update(next: Layout) {
    undo([...past.slice(-29), layout]);
    redo([]);
    change(next);
  }
  function move(id: string, p: Point) {
    const from = layout.positions[id];
    const to = { x: clamp(p.x, 100), y: clamp(p.y, 4096) };
    if (from.x === to.x && from.y === to.y) return;
    update({ ...layout, positions: { ...layout.positions, [id]: to } });
  }
  const [editing, setEditing] = useState(false);
  const hidden = parts.filter((p) => layout.hidden?.includes(p.id));
  const visible = parts.filter((p) => !layout.hidden?.includes(p.id));
  const height = Math.max(
    110,
    ...visible.map(
      (p) => layout.positions[p.id].y + itemHeight(p, layout) + 10,
    ),
  );
  function resize(part: Component, width: number) {
    const id = part.id;
    const next = { ...layout, widths: { ...layout.widths, [id]: width } };
    if (width === 100) {
      // Push only the rows that would be covered by the enlarged display.
      const start = layout.positions[id].y;
      const rest = Object.entries(layout.positions).filter(
        ([k, at]) => k !== id && at.y >= start,
      );
      const top = Math.min(...rest.map(([, p]) => p.y));
      const shift = start + itemHeight(part, next) + 10 - top;
      if (shift > 0) {
        next.positions = { ...layout.positions };
        for (const [k, at] of rest)
          next.positions[k] = { ...at, y: clamp(at.y + shift, 4096) };
      }
    }
    update(next);
  }
  return (
    <>
      <div className="panel-row studio-tools">
        <Button
          variant={editing ? "soft" : "ghost"}
          color="gray"
          aria-pressed={editing}
          onClick={() => setEditing(!editing)}
        >
          {editing ? "完成" : "编辑排版"}
        </Button>
        <IconButton
          aria-label="撤销排版"
          data-tip="撤销排版"
          disabled={!past.length}
          onClick={() => {
            redo([...future, layout]);
            change(past.at(-1)!);
            undo(past.slice(0, -1));
          }}
        >
          <Undo2 size={15} />
        </IconButton>
        <IconButton
          aria-label="重做排版"
          data-tip="重做排版"
          disabled={!future.length}
          onClick={() => {
            undo([...past, layout]);
            change(future.at(-1)!);
            redo(future.slice(0, -1));
          }}
        >
          <Redo2 size={15} />
        </IconButton>
        <Button
          variant="ghost"
          color="gray"
          onClick={() => update(arrange(parts, { ...layout, positions: {} }))}
        >
          <Grid2X2 size={14} />
          自动排列
        </Button>
      </div>
      <div className="studio-content">
        {layout.picture && (
          <LegacyPicture value={layout.picture} parts={parts} locate={locate} />
        )}
        {hidden.length > 0 && (
          <div className="studio-hidden">
            {hidden.map((p) => (
              <Button
                key={p.id}
                variant="soft"
                color="gray"
                onClick={() =>
                  update({
                    ...layout,
                    hidden: layout.hidden?.filter((id) => id !== p.id),
                  })
                }
                data-tip={mouseViews.has(p.id) ? undefined : caption(p)}
              >
                显示 {nameOf(doc, p)}
              </Button>
            ))}
          </div>
        )}
        <div
          ref={stage}
          className={"studio-surface" + (editing ? " arranging" : "")}
          style={{
            height: drag ? Math.max(height + 110, drag.at.y + 112) : height,
          }}
        >
          {visible.map((p) => {
            const id = p.id,
              mouse = mouseViews.get(id),
              title =
                mouse?.group.x === p
                  ? mouse.group.data.label || "鼠标输入"
                  : nameOf(doc, p);
            const name = parts.some(
              (other) => other !== p && nameOf(doc, other) === title,
            )
              ? title +
                " · " +
                (1 + parts.filter((q) => nameOf(doc, q) === title).indexOf(p))
              : title;
            const point = layout.positions[id],
              active = drag?.id === id,
              { x, y } = active ? drag.at : point;
            const bits = panel.pins[id]?.bits;
            const attrs = p.attributes;
            const led =
              p.name === "LED" ||
              (p.name === "Pin" && !canPress(p) && bits?.length === 1);
            const on = bits === (attrs.active === "false" ? "0" : "1");
            const pin = p.name === "Pin";
            const image = isPictureDevice(doc, p),
              width = itemWidth(p, layout);
            const trackFraction = (100 - width) / 100;
            return (
              <div
                key={id}
                className={"studio-item" + (active ? " dragging" : "")}
                style={{
                  left: x * trackFraction + "%",
                  top: y,
                  width: width + "%",
                  height: itemHeight(p, layout),
                }}
                data-projection={id}
                data-selected={selected.includes(id) || undefined}
                onClick={(e) => {
                  if (editing && !(e.target as Element).closest("button"))
                    locate(id);
                }}
                data-tip={mouse ? undefined : caption(p)}
              >
                <div className="studio-head">
                  <button
                    type="button"
                    className="studio-grip"
                    aria-label={"移动 " + name}
                    data-tip="拖动排版，或用方向键微调"
                    onPointerDown={(e) => {
                      if (e.button !== 0 || !e.isPrimary) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setDrag({
                        id,
                        pointer: e.pointerId,
                        start: { x: e.clientX, y: e.clientY },
                        at: point,
                      });
                    }}
                    onPointerMove={(e) => {
                      if (
                        !active ||
                        drag.pointer !== e.pointerId ||
                        !stage.current
                      )
                        return;
                      const track =
                        stage.current.getBoundingClientRect().width *
                        trackFraction;
                      setDrag({
                        ...drag,
                        at: {
                          x: clamp(
                            point.x +
                              (track
                                ? (100 * (e.clientX - drag.start.x)) / track
                                : 0),
                            100,
                          ),
                          y: clamp(point.y + e.clientY - drag.start.y, 4096),
                        },
                      });
                    }}
                    onPointerUp={(e) => {
                      if (active && drag.pointer === e.pointerId) {
                        if (
                          editing &&
                          Math.hypot(
                            e.clientX - drag.start.x,
                            e.clientY - drag.start.y,
                          ) < 3
                        )
                          locate(id);
                        else move(id, drag.at);
                        setDrag(undefined);
                      }
                    }}
                    onLostPointerCapture={() => setDrag(undefined)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        setDrag(undefined);
                        e.stopPropagation();
                        return;
                      }
                      const dx =
                        Number(e.key === "ArrowRight") -
                        Number(e.key === "ArrowLeft");
                      const dy =
                        Number(e.key === "ArrowDown") -
                        Number(e.key === "ArrowUp");
                      if (dx || dy) {
                        e.preventDefault();
                        e.stopPropagation();
                        move(id, { x: x + dx * 3, y: y + dy * 4 });
                      }
                    }}
                  >
                    <GripHorizontal size={15} />
                    <span>{p.name === "Button" ? "" : name}</span>
                  </button>
                  {mouse && !editing && (
                    <button
                      className="mouse-toggle"
                      type="button"
                      disabled={mouse.disabled}
                      onClick={mouse.toggle}
                    >
                      {mouse.active ? "停用鼠标" : "启用鼠标"}
                    </button>
                  )}
                  {editing && image && (
                    <button
                      type="button"
                      aria-label={(width === 100 ? "缩小 " : "放大 ") + name}
                      data-tip="调整投影大小"
                      onClick={() => resize(p, width === 100 ? 48 : 100)}
                    >
                      {width === 100 ? (
                        <Minimize2 size={14} />
                      ) : (
                        <Maximize2 size={14} />
                      )}
                    </button>
                  )}
                  {editing && (
                    <button
                      type="button"
                      aria-label={"隐藏 " + name}
                      data-tip="仅从作品隐藏"
                      onClick={() =>
                        update({
                          ...layout,
                          hidden: [...(layout.hidden ?? []), id],
                        })
                      }
                    >
                      <EyeOff size={14} />
                    </button>
                  )}
                  <button
                    className="studio-locate"
                    type="button"
                    aria-label={"定位 " + name}
                    data-tip={"在电路中定位 " + (mouse ? name : caption(p))}
                    onClick={() => locate(id)}
                  >
                    <LocateFixed size={15} />
                  </button>
                </div>
                {mouse ? (
                  <MouseSurface
                    control={mouse}
                    panel={panel}
                    image={image ? p : undefined}
                    editing={editing}
                  />
                ) : image ? (
                  <button
                    type="button"
                    className="image-projection"
                    aria-label={"编辑元件 " + name}
                    data-tip="定位并编辑图片显示器"
                    onClick={() => locate(id)}
                  >
                    <Display
                      data={pictureData(p)}
                      axes={panel.pins[id]?.axes}
                    />
                  </button>
                ) : canPress(p) ? (
                  <div className="studio-action">
                    <Button
                      aria-label={name + "按一下"}
                      disabled={editing || disabled || bits !== "0"}
                      onKeyDown={(e) => {
                        if (e.repeat && (e.key === "Enter" || e.key === " "))
                          e.preventDefault();
                      }}
                      onClick={() => pulse(id)}
                    >
                      {pin ? "按一下" : name}
                    </Button>
                    {pin && (
                      <Button
                        variant="soft"
                        aria-pressed={bits === "1"}
                        aria-label={name}
                        disabled={editing || disabled}
                        onClick={() => toggle(id)}
                      >
                        {bits ?? "—"}
                      </Button>
                    )}
                  </div>
                ) : (
                  <output
                    aria-label={name}
                    className="studio-value"
                    data-tip={bits || ""}
                  >
                    {led ? (
                      <span
                        className="studio-lamp"
                        aria-label={
                          on
                            ? "亮"
                            : bits === "1" || bits === "0"
                              ? "灭"
                              : "未知"
                        }
                        style={{
                          background:
                            bits === "1" || bits === "0"
                              ? on
                                ? color(attrs.color, "#ef4444")
                                : color(attrs.offcolor, "#404040")
                              : "var(--warning)",
                        }}
                      />
                    ) : (
                      numberText(p, bits)
                    )}
                  </output>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}
