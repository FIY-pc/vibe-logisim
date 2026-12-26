import { useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowUp,
  Move,
  SlidersHorizontal,
  ArrowDown,
  Copy,
  ImagePlus,
  Layers,
  Redo2,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { Button } from "../../design/ui";
import { IconButton } from "../../shared/IconButton";
import { imageURL, type DisplayProps } from "./DisplaySurface";
import {
  layerName,
  reason,
  validateDisplay,
  type Input,
  type TextLayer,
  type ShapeLayer,
  type DisplayLayer,
  type DisplayDefinition,
} from "./definition";
import { displayFrame } from "./frame";
import { TextContent } from "./TextContent";
import { editFrame, initialViews, type LayerViews } from "./designFrame";
import { Frames, PictureStrip } from "./Picture";
import { Menu, MenuItem, MenuSeparator } from "../../shared/Menu";
import { DraftField, FormulaField } from "./Fields";
import { PlacementTools } from "./PlacementTools";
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
  saveKey?: string | null;
  onSave?: () => Promise<boolean>;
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
  saveKey,
  onSave,
  onUndo,
  onRedo,
}: DisplayEditorProps) {
  const [selection, choose] = useState<string[]>([]);
  const paper = useRef<HTMLDivElement>(null);
  const contentField = useRef<HTMLTextAreaElement>(null);
  const [draftText, write] = useState<TextLayer | ShapeLayer>();
  const [list, showList] = useState<boolean>();
  const [details, showDetails] = useState<"frames" | "properties">();

  const [translate, shift] = useState(false);
  const [error, report] = useState("");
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
  // A new label joins the document only when its first edit is committed.
  const creating = draftText?.kind === "text" && !selection.length;
  const textLayer = creating
    ? draftText
    : layer && layer.kind !== "image" && layer.kind !== "group"
      ? layer
      : undefined;
  const drawing =
    draftText && draftText.id === textLayer?.id
      ? {
          ...definition,
          layers: creating
            ? [...layers, draftText]
            : replaceLayer(layers, draftText),
        }
      : definition;
  const frame = displayFrame(drawing, values);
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
  const preview = editFrame(drawing, values, views, frame);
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
    layerHidden: current?.hidden,
    declare: (port: Input) =>
      save({ ...definition, inputs: [...inputs, port] }),
  };
  function select(ids: string[] = []) {
    shift(false);
    showDetails(undefined);
    choose(ids);
    write(undefined);
    report("");
  }
  function save(next: DisplayDefinition, id: string | string[] = selected) {
    try {
      validateDisplay(next);
      if (next.layers !== layers || next.inputs !== inputs) onChange(next);
      const after = typeof id === "string" ? [id] : id;
      if (
        (after.length === 1 && after[0] === layer?.id) ||
        (creating && !after.length)
      ) {
        shift(false);
        report("");
      } else select(after);
      return true;
    } catch (e) {
      report(reason(e));
      return false;
    }
  }
  function commit(next: DisplayLayer[], ids: string[]) {
    save({ ...definition, layers: next }, ids);
  }
  function update(next: DisplayLayer) {
    return save({ ...definition, layers: replaceLayer(layers, next) }, next.id);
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
    paper,
  );
  function place(
    kind: "text" | ShapeLayer["kind"],
    at?: { x: number; y: number },
  ) {
    const position = {
      id: newId(),
      x: at?.x ?? Math.round(w / 2),
      y: at?.y ?? Math.round(h / 2),
    };
    if (kind === "text") {
      select();
      write({
        ...position,
        kind,
        size: Math.max(1, Math.round(h / 8)),
        color: "#18334d",
        content: "",
      });
      return;
    }
    const width = Math.max(1, Math.round(w / 4));
    const height = kind === "line" ? 0 : Math.max(1, Math.round(h / 6));
    add({ ...position, kind, width, height, fill: "#078265" });
  }
  function add(next: DisplayLayer) {
    return save({ ...definition, layers: [...layers, next] }, next.id);
  }
  function finishText(persist = false) {
    if (creating && draftText?.content) {
      if (!add(draftText)) return;
    } else if (
      textLayer &&
      draftText?.id === textLayer.id &&
      (textLayer.content ?? "") !== draftText.content
    ) {
      const content = draftText.content ?? "";
      const next =
        textLayer.kind === "text"
          ? { ...textLayer, content }
          : { ...textLayer, content: content || undefined };
      if (!update(next)) return;
    }
    if (!persist || !onSave) {
      write(undefined);
      return;
    }
    // Preserve a rejected draft, and never clear newer typing when a
    // previous save completes. A blank new field is still being edited.
    void onSave().then((applied) => {
      if (applied && !(creating && !draftText?.content))
        write((latest) => (latest === draftText ? undefined : latest));
    });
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
  const properties = !!(selected.length || creating || error);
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
        if (
          e.nativeEvent.isComposing ||
          (e.target as Element).closest(
            'input,textarea,select,[contenteditable="true"]',
          )
        )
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
        <PlacementTools paper={paper} onPlace={place} />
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
        definition={drawing}
        paper={paper}
        newTextId={creating ? draftText.id : undefined}
        editContent={() => contentField.current?.focus()}
        images={images}
        selected={selected}
        objectMenu={commands}
        designFrame={(d, v) =>
          d === drawing && v === values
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
                key={detail ?? (creating ? draftText.id : selected.join(","))}
              >
                <div className="ds-row">
                  {detail && (
                    <IconButton
                      title="返回对象"
                      icon={<ArrowLeft />}
                      onClick={() => showDetails(undefined)}
                    />
                  )}
                  {layer && !detail ? (
                    <DraftField
                      label="名称"
                      value={layer.name ?? ""}
                      heading={
                        layer.kind === "text"
                          ? "文字"
                          : layerName({ ...layer, name: undefined })
                      }
                      set={(name) =>
                        update({ ...layer, name: name.trim() || undefined })
                      }
                    />
                  ) : (
                    <strong>
                      {detail === "frames"
                        ? "图集"
                        : detail
                          ? "对象属性"
                          : creating
                            ? "文字"
                            : selected.length
                              ? "已选 " + selected.length + " 层"
                              : "画面"}
                    </strong>
                  )}
                  {layer && !detail && <Menu label="对象操作">{commands}</Menu>}
                  <IconButton
                    title="关闭属性"
                    icon={<X />}
                    onClick={() => select()}
                  />
                </div>
                {error && <small role="alert">{error}</small>}
                {!detail && textLayer && (
                  <TextContent
                    inputs={inputs}
                    value={draftText?.content ?? textLayer.content ?? ""}
                    field={contentField}
                    shape={textLayer.kind !== "text"}
                    autoFocus={creating}
                    declare={context.declare}
                    onChange={(content) => write({ ...textLayer, content })}
                    saveKey={onSave ? saveKey : null}
                    onCommit={finishText}
                    onCancel={() => write(undefined)}
                  />
                )}
                {selected.length > 1 && (
                  <MultiSelection
                    definition={definition}
                    ids={selected}
                    commit={commit}
                  />
                )}
                {detail === "frames" && indexed && (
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
                {detail === "properties" && layer && (
                  <>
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
                {!detail && layer && (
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
                        item={shown}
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
