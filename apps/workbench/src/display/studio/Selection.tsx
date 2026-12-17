import { compile, type Input } from "./formula";
import { Thumbnail } from "./Preview";
import type { DisplayProps } from "./DisplaySurface";
import { useState } from "react";
import { Button, ActionRow } from "../../design/ui";
import { Checkbox } from "../../shared/Checkbox";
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
  initial,
  inputs,
  images,
}: {
  layers: DisplayLayer[];
  initial: string[];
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
  const [ids, set] = useState(initial);
  const picked = ids.filter((id) => layers.some((l) => l.id === id));
  return (
    <>
      {!layers.length && <small>还没有图层</small>}
      {[...layers].reverse().map((l) => (
        <div className="ds-row ds-layer" key={l.id}>
          <Checkbox
            label={"选取 " + layerName(l)}
            checked={picked.includes(l.id)}
            onCheckedChange={(active) =>
              set(
                active ? [...picked, l.id] : picked.filter((id) => id !== l.id),
              )
            }
          />
          <ActionRow onClick={() => select([l.id])}>
            <Thumbnail layer={l} images={images} />
            <span className="ds-grow">{layerName(l)}</span>
            {origin(l)}
          </ActionRow>
        </div>
      ))}
      {!!picked.length && (
        <Button variant="soft" onClick={() => select(picked)}>
          选中 {picked.length} 层
        </Button>
      )}
    </>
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
        <small>请先解组，再和其他对象组合。</small>
      ) : !continuous ? (
        <small>有未选图层夹在中间，请先调整顺序，以免改变遮挡关系。</small>
      ) : null}
      {(["x", "y"] as const).map((axis) => {
        const fixed = selected.every(
          (l) =>
            typeof l[axis] === "number" &&
            (l.kind === "text" ||
              l.kind === "group" ||
              typeof (axis === "x" ? l.width : l.height) === "number"),
        );
        return (
          fixed && (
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
          )
        );
      })}
      {selected.some((l) => l.kind === "text" || l.kind === "group") && (
        <small>文字与组合按定位点对齐。</small>
      )}
      {selected.map((l) => (
        <ActionRow key={l.id} onClick={() => commit(layers, [l.id])}>
          {layerName(l)}
        </ActionRow>
      ))}
    </>
  );
}
