import { useState } from "react";
import {
  ChevronRight,
  EyeOff,
  ImageOff,
  ImagePlus,
  Plus,
  Trash2,
} from "lucide-react";
import { Button, TextField } from "../../design/ui";
import { Select } from "../../shared/Select";
import { IconButton } from "../../shared/IconButton";
import type { ImageLayer } from "./definition";
import { imageURL, type DisplayProps } from "./DisplaySurface";
import { FormulaField, type FieldContext } from "./Fields";
import { pictures } from "./designFrame";

export type PickImage = (target?: ImageLayer, frame?: number) => void;
export interface PictureProps {
  images: DisplayProps["images"];
  pick: PickImage;
  openFrames: () => void;
}
type ImageProps = PictureProps &
  FieldContext & { layer: ImageLayer; update: (layer: ImageLayer) => void };

function Slot({
  name,
  images,
}: {
  name?: string | null;
  images: DisplayProps["images"];
}) {
  const [failed, fail] = useState("");
  if (name == null) return <EyeOff aria-label="不显示" />;
  const src = imageURL(name, images);
  return !src || failed === src ? (
    <ImageOff className="ds-missing" aria-label={"缺少图片 · " + name} />
  ) : (
    <img src={src} alt="" onError={() => fail(src)} />
  );
}
function choices(d: FieldContext["definition"]) {
  return Object.keys(d.assets ?? {}).map((k) => ({
    value: "key:" + k,
    label: k,
  }));
}
export function Picture({
  layer,
  update,
  images,
  pick,
  openFrames,
  ...context
}: ImageProps) {
  const { source } = layer;
  if (typeof source === "string")
    return (
      <>
        <div className="ds-row">
          <Select
            label="图片素材"
            value={"key:" + source}
            options={choices(context.definition)}
            onChange={(v) => update({ ...layer, source: v.slice(4) })}
          />
          <Button variant="soft" onClick={() => pick(layer)}>
            换图
          </Button>
        </div>
        <Button
          variant="ghost"
          color="gray"
          onClick={() => {
            update({ ...layer, source: { index: 0, frames: { 0: source } } });
            openFrames();
          }}
        >
          按编号换图
        </Button>
      </>
    );
  return (
    <FormulaField
      {...context}
      label="图号"
      value={source.index}
      set={(index) => update({ ...layer, source: { ...source, index } })}
    />
  );
}

export function PictureStrip({
  layer,
  images,
  imageNumber,
  select,
  openFrames,
}: {
  layer: ImageLayer;
  images: DisplayProps["images"];
  imageNumber?: number;
  select: (n: number) => void;
  openFrames: () => void;
}) {
  if (typeof layer.source === "string") return null;
  const missing = pictures(layer).filter((k) => !imageURL(k, images));
  const frames = Object.entries(layer.source.frames).filter(
    ([, asset]) => asset !== null,
  );
  return (
    <div className="ds-samples">
      <div className="ds-row">
        <small className="ds-grow">预览图案</small>
        <button type="button" className="ds-atlas" onClick={openFrames}>
          {missing.length > 0 && (
            <small role="status">缺 {missing.length} 张</small>
          )}
          编辑图集
          <ChevronRight size={14} />
        </button>
      </div>
      {!!frames.length && (
        <div className="ds-options">
          {frames.map(([k, asset]) => (
            <button
              type="button"
              key={k}
              aria-label={"预览图号 " + k}
              aria-pressed={imageNumber === Number(k)}
              title={k + " · " + asset}
              onClick={() => select(Number(k))}
            >
              <Slot name={asset} images={images} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Frames({
  layer,
  update,
  images,
  pick,
  imageNumber,
  number,
  select,
  ...context
}: Omit<ImageProps, "openFrames"> & {
  number?: number;
  imageNumber?: number;
  select: (n?: number) => void;
}) {
  const [draft, setSlot] = useState<string>();
  const { source } = layer;
  if (typeof source === "string") return null;
  const { frames } = source;
  const keys = Object.keys(frames);
  const n =
    number !== undefined && Object.hasOwn(frames, number)
      ? number
      : imageNumber !== undefined && Object.hasOwn(frames, imageNumber)
        ? imageNumber
        : keys.length
          ? Number(keys[0])
          : undefined;
  let empty = 1;
  while (Object.hasOwn(frames, empty)) empty++;
  const slot = draft ?? String(empty);
  const options = choices(context.definition);
  const valid =
    /^(0|[1-9]\d*)$/.test(slot) &&
    Number.isSafeInteger(Number(slot)) &&
    !Object.hasOwn(frames, slot);
  function save(frames: Record<string, string | null>) {
    if (typeof source !== "string")
      update({ ...layer, source: { ...source, frames } });
  }
  return (
    <>
      <FormulaField
        {...context}
        label="图号"
        value={source.index}
        set={(index) => update({ ...layer, source: { ...source, index } })}
      />
      <div className="ds-tiles">
        {keys.map((k) => (
          <button
            type="button"
            key={k}
            aria-label={"选择图号 " + k}
            title={k + " · " + (frames[k] ?? "不显示")}
            aria-pressed={n === Number(k)}
            onClick={() => select(Number(k))}
          >
            <Slot name={frames[k]} images={images} />
            <span>{k}</span>
          </button>
        ))}
      </div>
      {n !== undefined && (
        <div className="ds-row">
          <span>{n}</span>
          <Select
            label={"图号 " + n}
            value={frames[n] === null ? "empty" : "key:" + frames[n]}
            options={[{ label: "不显示", value: "empty" }, ...options]}
            onChange={(v) =>
              save({ ...frames, [n]: v === "empty" ? null : v.slice(4) })
            }
          />
          <IconButton
            title={"导入图片到 " + n}
            icon={<ImagePlus />}
            onClick={() => pick(layer, n)}
          />
          <IconButton
            title={"移除图号 " + n}
            icon={<Trash2 />}
            onClick={() => {
              const next = { ...frames };
              delete next[n];
              save(next);
              select(undefined);
            }}
          />
        </div>
      )}
      <div className="ds-row">
        <TextField.Root
          aria-label="新图号"
          value={slot}
          onChange={(e) => setSlot(e.target.value)}
        />
        <Button
          variant="soft"
          disabled={!valid}
          onClick={() => {
            save({ ...frames, [slot]: null });
            select(Number(slot));
            setSlot(undefined);
          }}
        >
          <Plus />
          添加图号
        </Button>
      </div>
      <Select
        label="改用固定图"
        value=""
        placeholder="改用固定图…"
        options={options}
        onChange={(v) => update({ ...layer, source: v.slice(4) })}
      />
    </>
  );
}
