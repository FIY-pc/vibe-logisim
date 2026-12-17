import { compile, type Input } from "./formula";
import { Thumbnail } from "./Preview";
import type { DisplayProps } from "./DisplaySurface";
import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { drawn } from "./designFrame";
import type { DisplayItem } from "./frame";
import { Button } from "../../design/ui";
import {
  layerName,
  type DisplayDefinition,
  type DisplayLayer,
  type DisplayObject,
} from "./definition";
import { groupLayers } from "./arrange";
import { newId } from "./layers";
import { offset } from "./move";

type Commit = (layers: DisplayLayer[], ids: string[]) => void;
export function LayerList({
  layers,
  select,
  selected,
  stage,
  toggle,
  inputs,
  images,
}: {
  layers: DisplayLayer[];
  selected: string[];
  stage: DisplayItem[];
  toggle: (layer: DisplayLayer, show: boolean) => void;
  inputs: Input[];
  images: DisplayProps["images"];
  select: (ids: string[]) => void;
}) {
  function origin(layer: DisplayLayer) {
    if (layer.kind !== "image" || typeof layer.source === "string") return;
    const names = new Set(
      compile(layer.source.index, inputs).refs.map((r) => r.name),
    );
    if (names.size === 1)
      return (
        <small aria-hidden="true" className="ds-source">
          {[...names][0]}
        </small>
      );
  }
  const list = useRef<HTMLDivElement>(null);
  const anchor = useRef<string>(undefined);
  const rows = [...layers].reverse();
  const roots = selected.filter((id) => layers.some((l) => l.id === id));
  const single = selected.length === 1 ? selected[0] : undefined;
  useLayoutEffect(() => {
    if (!single) return;
    anchor.current = single;
    list.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [single]);
  function pick(e: MouseEvent, id: string) {
    const from = roots.find((id) => id === anchor.current) ?? roots[0];
    const start = rows.findIndex((l) => l.id === from);
    if (e.shiftKey && start >= 0 && roots.length) {
      const end = rows.findIndex((l) => l.id === id);
      select(
        rows
          .slice(Math.min(start, end), Math.max(start, end) + 1)
          .map((l) => l.id),
      );
      return;
    }
    anchor.current = id;
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      select(
        roots.includes(id) ? roots.filter((v) => v !== id) : [...roots, id],
      );
    } else select([id]);
  }
  const items = new Map<string, DisplayItem>();
  for (const item of stage) {
    const id = item.group?.id ?? item.layer.id;
    if (!items.has(id) || drawn(item)) items.set(id, item);
  }
  return (
    <div ref={list} className="ds-list" role="group" aria-label="图层列表">
      {!layers.length && <small>还没有图层</small>}
      {rows.map((l) => {
        const item = items.get(l.id);
        const visible = !!item && drawn(item);
        const active =
          selected.includes(l.id) ||
          (l.kind === "group" &&
            l.children.some((c) => selected.includes(c.id)));
        const name = layerName(l);
        return (
          <div className="ds-layer" key={l.id} data-active={active}>
            <button
              type="button"
              className="ds-eye"
              aria-label={(visible ? "隐藏 " : "显示 ") + name}
              title={visible ? "在编辑画面中隐藏" : "在编辑画面中显示"}
              onClick={() => toggle(l, !visible)}
            >
              {visible ? <Eye size={16} /> : <EyeOff size={16} />}
            </button>
            <button
              type="button"
              className="ds-pick"
              aria-pressed={active}
              aria-label={name}
              title={name}
              onClick={(e) => pick(e, l.id)}
            >
              <Thumbnail
                layer={l}
                images={images}
                asset={visible ? item?.asset : undefined}
              />
              <span>{name}</span>
              {origin(l)}
            </button>
          </div>
        );
      })}
    </div>
  );
}
export function MultiSelection({
  definition,
  ids,
  commit,
}: {
  definition: DisplayDefinition;
  ids: string[];
  commit: Commit;
}) {
  const { layers, inputs } = definition;
  const selected = layers.filter((l) => ids.includes(l.id));
  if (selected.length < 2) return null;
  const first = layers.indexOf(selected[0]);
  const continuous =
    layers.indexOf(selected[selected.length - 1]) ===
    first + selected.length - 1;
  const groupable = selected.every(
    (l): l is DisplayObject => l.kind !== "group",
  );
  const axes = (["x", "y"] as const).filter((axis) =>
    selected.every(
      (l) =>
        typeof l[axis] === "number" &&
        (l.kind === "text" ||
          l.kind === "group" ||
          typeof (axis === "x" ? l.width : l.height) === "number"),
    ),
  );
  function align(axis: "x" | "y", edge: number) {
    const pos = (l: DisplayLayer) => {
      if (l.kind === "group" || l.kind === "text") return Number(l[axis]);
      const dim = axis === "x" ? l.width : l.height;
      const start =
        l.anchor === (axis === "x" ? "left" : "top")
          ? 0
          : l.anchor === (axis === "x" ? "right" : "bottom")
            ? 1
            : 0.5;
      return Number(l[axis]) + (edge - start) * Number(dim);
    };
    const coords = selected.map(pos);
    const min = Math.min(...coords),
      max = Math.max(...coords);
    const target = min + (max - min) * edge;
    commit(
      layers.map((l) =>
        ids.includes(l.id)
          ? { ...l, [axis]: offset(l[axis], target - pos(l)) }
          : l,
      ),
      ids,
    );
  }
  return (
    <>
      <Button
        onClick={() => {
          if (!groupable) return;
          const group = groupLayers(selected, newId(), inputs);
          const next = layers.slice();
          next.splice(first, selected.length, group);
          commit(next, [group.id]);
        }}
        disabled={!continuous || !groupable}
      >
        组合
      </Button>
      {!groupable ? (
        <small>先解组才能重新组合</small>
      ) : !continuous ? (
        <small>只能组合相邻图层</small>
      ) : null}
      {axes.map((axis) => (
        <div className="ds-wrap" key={axis}>
          {(axis === "x"
            ? ["左对齐", "水平居中", "右对齐"]
            : ["顶对齐", "垂直居中", "底对齐"]
          ).map((label, i) => (
            <Button
              variant="soft"
              color="gray"
              key={label}
              onClick={() => align(axis, i / 2)}
            >
              {label}
            </Button>
          ))}
        </div>
      ))}
      {axes.length > 0 &&
        selected.some((l) => l.kind === "text" || l.kind === "group") && (
          <small>文字与组合按定位点对齐。</small>
        )}
    </>
  );
}
