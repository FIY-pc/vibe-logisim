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
import { UnavailableInput } from "./formula";
import { editFrame, initialViews, type LayerViews } from "./designFrame";
import { Frames, PictureStrip } from "./Picture";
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
  running?: boolean;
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
  running = false,
  images,
  backLabel = "返回电路",
  onChange,
  importImage,
  onBack,
  onUndo,
  onRedo,
}: DisplayEditorProps) {
  const [selection, choose] = useState<string[]>([]);
  const [reading, readPanel] = useState(false);
  const [list, showList] = useState<boolean>();
  const [details, showDetails] = useState<"frames" | "properties">();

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
  const [views, setViews] = useState<LayerViews>(() =>
    hasTicks ? new Map() : initialViews(definition, frame),
  );
  // Starting or resuming playback should always reveal the circuit. A
  // single tick from the initial paused state also ends the illustration.
  const playback = running ? "running" : hasTicks ? "paused" : "initial";
  const [previous, setPrevious] = useState(playback);
  if (playback !== previous) {
    setPrevious(playback);
    if (running || (previous === "initial" && hasTicks)) setViews(new Map());
  }
  const preview = editFrame(definition, values, views, frame);
  const showLayers = list ?? layers.length > 0;
  function toggle(l: DisplayLayer, visible: boolean) {
    const next = new Map(views);
    for (const obj of l.kind === "group" ? l.children : [l]) {
      const number = next.get(obj.id)?.number;
      const skip =
        visible &&
        number !== undefined &&
        obj.kind === "image" &&
        typeof obj.source !== "string" &&
        obj.source.frames[number] == null;
      next.set(obj.id, { visible, number: skip ? undefined : number });
    }
    setViews(next);
  }
  function chooseSlot(number?: number) {
    if (!indexed) return;
    const next = new Map(views);
    if (number === undefined) next.delete(indexed.id);
    else next.set(indexed.id, { visible: true, number });
    setViews(next);
  }
  const shown = preview.stage.find((i) => i.layer.id === layer?.id);
  const slot = indexed ? views.get(indexed.id)?.number : undefined;
  const issue =
    layer &&
    frame.find(
      (i) =>
        (i.layer.id === layer.id || i.group?.id === layer.id) &&
        i.issue &&
        !i.waiting,
    )?.issue;
  const context = {
    definition,
    values,
    showExpression: current?.hidden,
    declare: (port: Input) =>
      save({ ...definition, inputs: [...inputs, port] }),
  };
  function select(ids: string[] = []) {
    shift(false);
    showDetails(undefined);
    choose(ids);
    readPanel(false);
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
        readPanel(false);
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
        size: Math.max(1, Math.round(h / (layers.length ? 9 : 4.5))),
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
  const properties = !!(selected.length || reading || error);
  const side = properties || showLayers;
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
            <MenuItem onSelect={() => showDetails("frames")}>编辑图集</MenuItem>
          )}
          <MenuItem
            icon={<SlidersHorizontal />}
            onSelect={() => showDetails("properties")}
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
        if (e.key === "Escape" && properties) {
          e.stopPropagation();
          if (translate) shift(false);
          else if (detail) showDetails(undefined);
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
        <span className="ds-divider" aria-hidden />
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
          aria-pressed={reading}
          onClick={() => {
            select();
            readPanel(!reading);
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
          aria-pressed={showLayers}
          onClick={() => showList(!showLayers)}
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
            <Move /> 取消整层平移
          </Button>
        ) : preview.showingSample ? (
          <div className="ds-design-note">
            {preview.placed && <small>位置示意</small>}
            <Button variant="ghost" onClick={() => setViews(new Map())}>
              恢复电路画面
            </Button>
          </div>
        ) : null}
        <div className="ds-row">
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
        </div>
      </header>
      <Stage
        {...context}
        images={images}
        selected={selected}
        objectMenu={commands}
        designFrame={(d, v) =>
          d === definition && v === values
            ? preview.stage
            : editFrame(d, v, views).stage
        }
        translate={translate}
        select={select}
        commit={commit}
      >
        {side && (
          <aside>
            {showLayers && (
              <div className="ds-layer-panel">
                <div className="ds-row">
                  <strong>图层</strong>
                  <IconButton
                    title="收起图层"
                    icon={<X />}
                    onClick={() => showList(false)}
                  />
                </div>
                <LayerList
                  inputs={inputs}
                  images={images}
                  layers={layers}
                  selected={selected}
                  toggle={toggle}
                  stage={preview.stage}
                  select={select}
                />
              </div>
            )}
            {properties && (
              <div
                className="ds-properties"
                key={reading ? "read" : (detail ?? selected.join(","))}
              >
                <div className="ds-row">
                  {detail && !reading && (
                    <IconButton
                      title="返回对象"
                      icon={<ArrowLeft />}
                      onClick={() => showDetails(undefined)}
                    />
                  )}
                  <strong
                    title={layer && !reading ? layerName(layer) : undefined}
                  >
                    {reading
                      ? "选择输入"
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
                  {!reading && layer && !detail && (
                    <Menu label="对象操作">{commands}</Menu>
                  )}
                  <IconButton
                    title="关闭属性"
                    icon={<X />}
                    onClick={() => select()}
                  />
                </div>
                {error && <small role="alert">{error}</small>}
                {reading && (
                  <>
                    {inputs.map((port) => {
                      let value;
                      try {
                        value = readText({ read: port.name }, inputs, values);
                      } catch (e) {
                        if (!(e instanceof UnavailableInput)) value = reason(e);
                      }
                      return (
                        <ActionRow
                          key={port.name}
                          onClick={() => read(port.name)}
                        >
                          <span>
                            {port.name} <small>{port.width} 位</small>
                          </span>
                          <span>
                            {value} <Plus aria-hidden size={14} />
                          </span>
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
                {!reading && selected.length > 1 && (
                  <MultiSelection
                    definition={definition}
                    ids={selected}
                    commit={commit}
                  />
                )}
                {!reading && detail === "frames" && indexed && (
                  <Frames
                    {...context}
                    layer={indexed}
                    images={images}
                    pick={pick}
                    imageNumber={shown?.imageNumber}
                    update={update}
                    number={slot}
                    select={chooseSlot}
                  />
                )}
                {!reading && detail === "properties" && layer && (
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
                {!reading && !detail && layer && (
                  <div className="ds-inspector">
                    {indexed && (
                      <PictureStrip
                        layer={indexed}
                        images={images}
                        imageNumber={
                          shown?.hidden ? undefined : shown?.imageNumber
                        }
                        select={chooseSlot}
                        openFrames={() => showDetails("frames")}
                      />
                    )}
                    {parent && (
                      <Button
                        variant="ghost"
                        onClick={() => select([parent.id])}
                      >
                        <ArrowLeft />
                        {layerName(parent)} · 组内位置
                      </Button>
                    )}
                    <div className="ds-pair">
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
                        openFrames={() => showDetails("frames")}
                      />
                    )}
                    <Button
                      variant="ghost"
                      color="gray"
                      onClick={() => showDetails("properties")}
                    >
                      <SlidersHorizontal />
                      对象属性
                    </Button>
                  </div>
                )}
              </div>
            )}
          </aside>
        )}
      </Stage>
    </section>
  );
}
