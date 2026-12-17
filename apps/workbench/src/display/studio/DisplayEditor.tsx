import { useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Move,
  SlidersHorizontal,
  ArrowDown,
  Copy,
  ImagePlus,
  Hash,
  Layers,
  Plus,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import { TextField, Button, ActionRow } from "../../design/ui";
import { IconButton } from "../../shared/IconButton";
import { imageURL, type DisplayProps } from "./DisplaySurface";
import {
  layerName,
  reason,
  validateDisplay,
  type Input,
  type DisplayLayer,
  type DisplayDefinition,
} from "./definition";
import { displayFrame, readText } from "./frame";
import { editFrame } from "./designFrame";
import { Frames } from "./Picture";
import { Menu, MenuItem, MenuSeparator } from "../../shared/Menu";
import { DraftField, FormulaField } from "./Fields";
import { Stage } from "./Stage";
import { Appearance, Transform } from "./Appearance";
import { GroupControls, MemberControls, SwapSource } from "./GroupControls";
import { ungroup } from "./arrange";
import {
  activeSelection,
  changeLayers,
  duplicate,
  findLayer,
  newId,
  parentOf,
  replaceLayer,
} from "./layers";
import { usePictures } from "./usePictures";
import { LayerList, MultiSelection } from "./Selection";
import "./studio.css";

export interface DisplayEditorProps extends DisplayProps {
  onChange: (next: DisplayDefinition) => void;
  onBack: () => void;
  backLabel?: string;
  hasTicks?: boolean;
  importImage?: (
    file: File,
  ) => Promise<{ key: string; path: string; url: string } | null>;
  onUndo?: () => void;
  onRedo?: () => void;
}

export function DisplayEditor({
  definition,
  values = {},
  hasTicks = false,
  images,
  backLabel = "返回电路",
  onChange,
  importImage,
  onBack,
  onUndo,
  onRedo,
}: DisplayEditorProps) {
  const [selection, choose] = useState<string[]>([]);
  const [requested, open] = useState<"read" | "layers">();
  const [dismissed, dismiss] = useState(false);
  const [details, showDetails] = useState<"frames" | "properties">();
  const [slot, chooseSlot] = useState<number>();
  const [translate, shift] = useState(false);
  const [error, report] = useState("");
  const [name, rename] = useState("");
  const [width, resize] = useState("4");
  const {
    layers,
    inputs,
    size: [w, h],
  } = definition;
  const selected = activeSelection(layers, selection);
  const layer =
    selected.length === 1 ? findLayer(layers, selected[0]) : undefined;
  const parent = parentOf(layers, layer?.id);
  const selectedGroup = layer?.kind === "group" ? layer : parent;
  const siblings = parent?.children ?? layers;
  const index = siblings.findIndex((l) => l.id === layer?.id);
  const frame = displayFrame(definition, values);
  const indexed =
    layer?.kind === "image" && typeof layer.source !== "string"
      ? layer
      : undefined;
  const detail =
    layer && (details !== "frames" || indexed) ? details : undefined;
  const current = frame.find((i) => i.layer.id === layer?.id);
  const key =
    indexed && typeof indexed.source !== "string" && slot !== undefined
      ? indexed.source.frames[slot]
      : undefined;
  const sample =
    key !== undefined &&
    indexed &&
    (detail === "frames" || (key !== null && current?.hidden && !hasTicks))
      ? { id: indexed.id, key }
      : undefined;
  const preview = editFrame(definition, values, selected, sample, frame);
  const panel =
    requested ??
    (!dismissed && !selected.length && preview.empty ? "layers" : undefined);
  function inspect(mode?: typeof details) {
    if (!current?.hidden || hasTicks || key == null) chooseSlot(undefined);
    showDetails(mode);
  }
  const shown = preview.stage.find((i) => i.layer.id === layer?.id);
  const example =
    indexed &&
    typeof indexed.source !== "string" &&
    current?.hidden &&
    shown?.asset
      ? Object.entries(indexed.source.frames).find(
          ([, key]) => key === shown.asset,
        )?.[0]
      : undefined;
  const issue =
    current?.issue ??
    frame.find((i) => i.group && i.group.id === layer?.id && i.issue)?.issue;
  const context = {
    definition,
    values,
    showExpression: current?.hidden,
    declare: (port: Input) =>
      save({ ...definition, inputs: [...inputs, port] }),
  };
  function select(ids: string[] = []) {
    shift(false);
    dismiss(true);
    showDetails(undefined);
    if (ids.length !== 1 || ids[0] !== layer?.id) chooseSlot(undefined);
    choose(ids);
    open(undefined);
    report("");
  }
  function save(next: DisplayDefinition, id: string | string[] = selected) {
    try {
      validateDisplay(next);
      if (next.layers !== layers || next.inputs !== inputs) onChange(next);
      const after = typeof id === "string" ? [id] : id;
      if (after.length === 1 && after[0] === layer?.id) {
        shift(false);
        report("");
        open(undefined);
      } else select(after);
    } catch (e) {
      report(reason(e));
    }
  }
  function commit(next: DisplayLayer[], ids: string[]) {
    save({ ...definition, layers: next }, ids);
  }
  function update(next: DisplayLayer) {
    save({ ...definition, layers: replaceLayer(layers, next) }, next.id);
  }
  function copy(source: DisplayLayer) {
    const next = duplicate(source);
    commit(
      changeLayers(layers, source.id, (list, i) => [
        ...list.slice(0, i + 1),
        next,
        ...list.slice(i + 1),
      ]),
      [next.id],
    );
  }
  function reorder(delta: number) {
    if (!layer) return;
    commit(
      changeLayers(layers, layer.id, (list, i) => {
        const next = list.slice();
        next.splice(i, 1);
        next.splice(i + delta, 0, layer);
        return next;
      }),
      selected,
    );
  }
  const { input, pick, load, pending } = usePictures(
    definition,
    importImage,
    save,
    report,
  );
  function center() {
    return {
      id: newId(),
      x: Math.round(w / 2),
      y: Math.round(h / 2),
      anchor: "center" as const,
    };
  }
  function add(next: DisplayLayer, source = inputs) {
    save({ ...definition, inputs: source, layers: [...layers, next] }, next.id);
  }
  function read(input: string, source = inputs) {
    add(
      {
        ...center(),
        kind: "text",
        size: Math.max(1, Math.round(h / 4.5)),
        color: "#18334d",
        content: [{ read: input }],
      },
      source,
    );
  }
  function remove() {
    const next =
      parent && layer
        ? changeLayers(layers, layer.id, (list, i) =>
            list.filter((_, j) => j !== i),
          )
        : layers.filter((l) => !selected.includes(l.id));
    commit(next, parent && parent.children.length > 1 ? [parent.id] : []);
  }
  const side = !!(selected.length || panel || error);
  const dynamic =
    layer && (typeof layer.x === "string" || typeof layer.y === "string");
  const commands = (
    <>
      {layer && (
        <>
          <MenuItem icon={<Copy />} onSelect={() => copy(layer)}>
            复制
          </MenuItem>
          {dynamic && (
            <MenuItem icon={<Move />} onSelect={() => shift(!translate)}>
              {translate ? "取消平移" : "平移整层"}
            </MenuItem>
          )}
          {siblings.length > 1 && (
            <>
              <MenuItem
                icon={<ArrowUp />}
                disabled={index === siblings.length - 1}
                onSelect={() => reorder(1)}
              >
                上移一层
              </MenuItem>
              <MenuItem
                icon={<ArrowDown />}
                disabled={!index}
                onSelect={() => reorder(-1)}
              >
                下移一层
              </MenuItem>
            </>
          )}
          <MenuSeparator />
          {indexed && (
            <MenuItem onSelect={() => inspect("frames")}>编辑图集</MenuItem>
          )}
          <MenuItem
            icon={<SlidersHorizontal />}
            onSelect={() => inspect("properties")}
          >
            对象属性
          </MenuItem>
          <MenuSeparator />
        </>
      )}
      <MenuItem icon={<Trash2 />} danger shortcut="Del" onSelect={remove}>
        删除
      </MenuItem>
    </>
  );
  return (
    <section
      className="display-editor"
      aria-label="编辑画面"
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.nativeEvent.isComposing)
          return;
        if (e.key === "Escape" && side) {
          e.stopPropagation();
          if (translate) shift(false);
          else if (detail) inspect();
          else select();
        }
        if (selected.length && (e.key === "Delete" || e.key === "Backspace")) {
          e.preventDefault();
          e.stopPropagation();
          remove();
        }
      }}
    >
      <header>
        <Button variant="ghost" onClick={onBack}>
          <ArrowLeft />
          {backLabel}
        </Button>
        <strong>显示器</strong>
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          ref={input}
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void load(file);
          }}
        />
        {importImage && (
          <Button
            variant="ghost"
            color="gray"
            onClick={() => pick()}
            disabled={pending}
          >
            <ImagePlus />
            {pending ? "导入中" : "图片"}
          </Button>
        )}
        <Button
          variant="ghost"
          color="gray"
          aria-pressed={panel === "read"}
          onClick={() => {
            select();
            open("read");
          }}
        >
          <Hash />
          读数
        </Button>
        <Button
          variant="ghost"
          color="gray"
          onClick={() =>
            add({
              ...center(),
              kind: "text",
              size: Math.max(1, Math.round(h / 8)),
              color: "#18334d",
              content: ["文字"],
            })
          }
        >
          <Type />
          文字
        </Button>
        <Button
          variant="ghost"
          color="gray"
          onClick={() => {
            const edge = Math.max(1, Math.round(Math.min(w, h) / 10));
            add({
              ...center(),
              y: Math.round(h * (layers.length ? 0.8 : 0.5)),
              kind: "rect",
              width: edge,
              height: edge,
              fill: "#078265",
            });
          }}
        >
          <Square />
          矩形
        </Button>
        <Button
          variant="ghost"
          color="gray"
          aria-pressed={panel === "layers"}
          onClick={() => {
            select(selected);
            if (panel !== "layers") open("layers");
          }}
        >
          <Layers />
          图层
          {layers.length > 0 && (
            <small aria-hidden="true">{layers.length}</small>
          )}
        </Button>
        <span className="ds-grow" />
        {translate ? (
          <Button variant="soft" onClick={() => shift(false)}>
            拖动以平移整层 · 取消
          </Button>
        ) : preview.showingSample ? (
          <small className="ds-design-note">
            {sample && detail === "frames"
              ? "预览图号 " + slot
              : "图层示意 · 仅供编辑"}
          </small>
        ) : null}
        <IconButton
          title="撤销"
          icon={<Undo2 />}
          disabled={!onUndo}
          onClick={() => onUndo?.()}
        />
        <IconButton
          title="重做"
          icon={<Redo2 />}
          disabled={!onRedo}
          onClick={() => onRedo?.()}
        />
      </header>
      <Stage
        {...context}
        images={images}
        selected={selected}
        objectMenu={commands}
        designFrame={(d, v) =>
          d === definition && v === values
            ? preview.stage
            : editFrame(d, v, selected, sample).stage
        }
        translate={translate}
        select={select}
        commit={commit}
      >
        {side && (
          <aside key={panel ?? selected.join(",")}>
            <div className="ds-row">
              {detail && !panel && (
                <IconButton
                  title="返回对象"
                  icon={<ArrowLeft />}
                  onClick={() => inspect()}
                />
              )}
              <strong title={layer && !panel ? layerName(layer) : undefined}>
                {panel === "read"
                  ? "读数显示哪个输入"
                  : panel === "layers"
                    ? "图层"
                    : detail === "frames"
                      ? "图集"
                      : detail
                        ? "对象属性"
                        : layer
                          ? layerName(layer)
                          : selected.length
                            ? "已选 " + selected.length + " 层"
                            : "画面"}
              </strong>
              {!panel && layer && !detail && (
                <Menu label="对象操作">{commands}</Menu>
              )}
              <IconButton
                title="关闭属性"
                icon={<X />}
                onClick={() => select()}
              />
            </div>
            {error && <small role="alert">{error}</small>}
            {panel === "read" && (
              <>
                {inputs.map((port) => {
                  let value;
                  try {
                    value = readText({ read: port.name }, inputs, values);
                  } catch (e) {
                    value = reason(e);
                  }
                  return (
                    <ActionRow key={port.name} onClick={() => read(port.name)}>
                      <span>
                        {port.name} <small>{port.width} 位</small>
                      </span>
                      <span>{value} ＋</span>
                    </ActionRow>
                  );
                })}
                <details open={!inputs.length}>
                  <summary>添加输入</summary>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      read(name.trim(), [
                        ...inputs,
                        { name: name.trim(), width: Number(width) },
                      ]);
                    }}
                  >
                    <TextField.Root
                      placeholder="输入名"
                      aria-label="输入名"
                      value={name}
                      onChange={(e) => rename(e.target.value)}
                    />
                    <TextField.Root
                      aria-label="位宽"
                      value={width}
                      onChange={(e) => resize(e.target.value)}
                    >
                      <TextField.Slot>位宽</TextField.Slot>
                    </TextField.Root>
                    <Button type="submit" variant="soft">
                      <Plus />
                      添加并放入读数
                    </Button>
                  </form>
                </details>
              </>
            )}
            {panel === "layers" && (
              <LayerList
                inputs={inputs}
                images={images}
                layers={layers}
                initial={selected.filter((id) =>
                  layers.some((l) => l.id === id),
                )}
                select={select}
              />
            )}
            {!panel && selected.length > 1 && (
              <MultiSelection
                definition={definition}
                ids={selected}
                commit={commit}
              />
            )}
            {!panel && detail === "frames" && indexed && (
              <Frames
                {...context}
                layer={indexed}
                images={images}
                pick={pick}
                imageNumber={
                  example !== undefined ? Number(example) : current?.imageNumber
                }
                update={update}
                number={slot}
                select={chooseSlot}
              />
            )}
            {!panel && detail === "properties" && layer && (
              <>
                <DraftField
                  label="名称"
                  value={layer.name ?? ""}
                  set={(name) => update({ ...layer, name })}
                />
                {layer.kind !== "group" && (
                  <Transform {...context} layer={layer} update={update} />
                )}
                <FormulaField
                  {...context}
                  label="显示条件"
                  value={layer.visible ?? 1}
                  set={(visible) => update({ ...layer, visible })}
                />
                <SwapSource
                  layer={layer}
                  inputs={inputs}
                  update={update}
                  copy={copy}
                />
              </>
            )}
            {!panel && !detail && layer && (
              <div className="ds-inspector">
                {parent && (
                  <Button variant="ghost" onClick={() => select([parent.id])}>
                    <ArrowLeft />
                    {layerName(parent)} · 组内位置
                  </Button>
                )}
                <div
                  className={
                    current?.hidden && dynamic ? "ds-stack" : "ds-pair"
                  }
                >
                  <FormulaField
                    {...context}
                    label="X"
                    value={layer.x}
                    set={(x) => update({ ...layer, x })}
                  />
                  <FormulaField
                    {...context}
                    label="Y"
                    value={layer.y}
                    set={(y) => update({ ...layer, y })}
                  />
                </div>
                {issue && <small role="status">{issue}</small>}
                {current?.hidden && !current.issue && (
                  <small>
                    {example !== undefined
                      ? "本帧隐藏，预览图号 " + example
                      : "本帧隐藏"}
                  </small>
                )}
                {current?.asset && !imageURL(current.asset, images) && (
                  <small role="status">缺少图片 · {current.asset}</small>
                )}
                {selectedGroup && (
                  <MemberControls
                    {...context}
                    group={selectedGroup}
                    member={layer.kind === "group" ? undefined : layer}
                    update={update}
                  />
                )}
                {layer.kind === "group" ? (
                  <GroupControls
                    group={layer}
                    select={(id) => select([id])}
                    split={() => {
                      const children = ungroup(layer);
                      commit(
                        layers.flatMap((l) =>
                          l.id === layer.id ? children : [l],
                        ),
                        children.map((c) => c.id),
                      );
                    }}
                  />
                ) : (
                  <Appearance
                    {...context}
                    layer={layer}
                    update={update}
                    pick={pick}
                    images={images}
                    imageNumber={
                      example !== undefined
                        ? Number(example)
                        : current?.imageNumber
                    }
                    openFrames={() => inspect("frames")}
                  />
                )}
                <Button
                  variant="ghost"
                  color="gray"
                  onClick={() => inspect("properties")}
                >
                  <SlidersHorizontal />
                  对象属性
                </Button>
              </div>
            )}
          </aside>
        )}
      </Stage>
    </section>
  );
}
