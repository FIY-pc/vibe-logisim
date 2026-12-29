import { useRef, useState } from "react";
import { Button, TextField } from "../design/ui";
import { images } from "./profile";
import { type Component, type Edit } from "../shared/types";
import { usePictureInputs } from "./Display";
import { pictureData, type PictureDevice, coordinates } from "./picture";
import { legacyPicture } from "./binding";
import { useView } from "../app/hooks";
import "./picture.css";

async function png(f: File) {
  if (f.size > 768 * 1024) throw Error("请选择小于 768 KiB 的 PNG。");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(Error("图片读取失败。"));
    reader.readAsDataURL(f);
  });
  if (!images({ 0: data })) throw Error("请选择宽高均不超过 2048 的 PNG。");
  const img = new Image();
  img.src = data;
  await img.decode();
  return data;
}

function Numeric({
  name,
  value,
  min,
  max,
  onChange,
}: {
  name: string;
  value: number;
  min: number;
  max: number;
  onChange: (n: number) => void;
}) {
  return (
    <TextField.Root
      key={value}
      type="number"
      min={min}
      max={max}
      aria-label={name}
      data-tip={name}
      defaultValue={value}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.currentTarget.value = String(value);
          e.stopPropagation();
        }
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
      onBlur={(e) => {
        const n = e.currentTarget.valueAsNumber;
        if (!Number.isInteger(n) || n < min || n > max)
          e.currentTarget.value = String(value);
        else if (value !== n) onChange(n);
      }}
    />
  );
}

export function PictureInspector({
  part,
  edit,
}: {
  part: Component;
  edit: (e: Edit) => Promise<void>;
}) {
  const data = pictureData(part);
  const { doc, circuit } = useView();
  const legacy = doc && circuit && legacyPicture(doc, circuit.name);
  const [error, setError] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const target = useRef<"image" | "background">("image");
  const axes = usePictureInputs(part.id);
  if (!data)
    return (
      <div className="quiet-empty">图片属性损坏或版本过新，已保留原件。</div>
    );
  const [x, y] = coordinates(data, axes);
  const width = Number(part.attributes.matrixcols || 4);
  function update(changes: Partial<PictureDevice>, bits?: number) {
    const raw = JSON.stringify({ ...data, ...changes });
    if (raw.length > 2_080_000) {
      setError("两张图片合计过大，请压缩后再试。");
      return;
    }
    setError("");
    void edit({
      kind: "attributes",
      id: part.id,
      values: {
        vibePicture: raw,
        ...(bits ? { matrixcols: String(bits) } : {}),
      },
    }).catch((e) => setError(String(e)));
  }
  function choose(key: "image" | "background") {
    target.current = key;
    file.current?.click();
  }
  async function load(f: File) {
    const key = target.current;
    try {
      const image = await png(f);
      if (file.current) update({ [key]: image });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  return (
    <>
      <div className="panel-heading">
        图片显示器{" "}
        <small>
          ({part.location.x}, {part.location.y})
        </small>
      </div>
      <div className="inspector-content picture-properties">
        <input
          hidden
          type="file"
          ref={file}
          accept="image/png"
          aria-label="选择 PNG"
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (f) void load(f);
          }}
        />
        <div className="picture-choice">
          {data.image && <img src={data.image} alt="当前图片" />}
          <Button onClick={() => choose("image")}>
            {data.image ? "更换图片" : "选择图片"}
          </Button>
          <Button
            variant="ghost"
            color="gray"
            onClick={() => choose("background")}
          >
            {data.background ? "换背景" : "加背景"}
          </Button>
        </div>
        {data.background && (
          <Button
            variant="ghost"
            onClick={() => update({ background: undefined })}
          >
            移除背景
          </Button>
        )}
        {legacy && (
          <Button
            variant="soft"
            onClick={() =>
              update({
                image: legacy.image,
                background: legacy.background,
                size: legacy.size,
                x: { offset: legacy.x.offset, step: legacy.x.step },
                y: { offset: legacy.y.offset, step: legacy.y.step },
              })
            }
          >
            沿用旧图和参数，单独接线
          </Button>
        )}
        {error && (
          <p role="alert" className="property-error">
            {error}
          </p>
        )}
        <label>
          标签
          <TextField.Root
            aria-label="标签"
            key={data.label}
            maxLength={80}
            defaultValue={data.label}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.value = data.label;
                e.stopPropagation();
              }
              if (e.key === "Enter" || e.key === "Escape")
                e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const label = e.currentTarget.value.trim();
              if (label !== data.label) update({ label });
            }}
          />
        </label>
        <label>
          图片宽度
          <Numeric
            name="图片宽度"
            min={4}
            max={160}
            value={data.size}
            onChange={(size) => update({ size })}
          />
        </label>
        <label>
          X / Y 位宽
          <Numeric
            name="X / Y 位宽"
            min={1}
            max={32}
            value={width}
            onChange={(bits) => update({}, bits)}
          />
        </label>
        <div className="device-axes">
          <small>输入</small>
          <small>起点</small>
          <small>步长</small>
          <small>坐标</small>
          {(["x", "y"] as const).map((axis, i) => {
            const name = axis.toUpperCase(),
              a = data[axis];
            const value = axes?.[i],
              pos = i ? y : x;
            return (
              <div key={axis}>
                <span
                  data-tip={
                    !axes
                      ? "未仿真"
                      : value === null
                        ? "未接线，使用起点"
                        : value
                  }
                >
                  {name}
                </span>
                <Numeric
                  name={name + " 起点"}
                  min={-4096}
                  max={4096}
                  value={a.offset}
                  onChange={(offset) => update({ [axis]: { ...a, offset } })}
                />
                <Numeric
                  name={name + " 步长"}
                  min={-320}
                  max={320}
                  value={a.step}
                  onChange={(step) => update({ [axis]: { ...a, step } })}
                />
                <output
                  aria-label={name + " 坐标"}
                  data-tip={String(pos ?? "未知")}
                >
                  {pos ?? "—"}
                </output>
              </div>
            );
          })}
        </div>
        <small>画面 320 × 180，未接线时停在起点。</small>
        {axes && (
          <small>
            输入　
            {axes
              .map(
                (v, i) =>
                  (i ? "Y " : "X ") +
                  (v == null
                    ? "未接"
                    : /^[01]+$/.test(v)
                      ? parseInt(v, 2)
                      : "未知"),
              )
              .join("　")}
          </small>
        )}
        <details>
          <summary>在原版 Logisim 中显示图片</summary>
          从「文件 → 导出工程」打包。若包内有 logisim
          文件夹，原版可打开其中的副本查看图片。继续编辑请用 Vibe Logisim 打开
          project 文件夹里的电路。
        </details>
      </div>
    </>
  );
}
