import { Button } from "../../design/ui";
import { Checkbox } from "../../shared/Checkbox";
import { Select } from "../../shared/Select";
import type {
  Anchor,
  DisplayObject,
  ImageLayer,
  Paint,
  ShapeLayer,
  TextLayer,
} from "./definition";
import { shapeTextColor, shapeTextSize, type DisplayItem } from "./frame";
import { Picture, type PictureProps } from "./Picture";
import { DraftField, FormulaField, type FieldContext } from "./Fields";

type Props<T> = FieldContext & { layer: T; update: (layer: T) => void };

function Color({
  label,
  value,
  set,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
}) {
  return (
    <div className="ds-row">
      <input
        type="color"
        aria-label={"选择" + label}
        value={value === "none" ? "#000000" : value}
        onChange={(e) => set(e.target.value)}
      />
      <DraftField label={label} value={value} set={set} />
    </div>
  );
}
function Colors({
  value,
  set,
  ...context
}: FieldContext & { value: Paint; set: (v: Paint) => void }) {
  return typeof value === "string" ? (
    <>
      <Color label="颜色" value={value} set={set} />
      <Button
        color="gray"
        variant="ghost"
        onClick={() =>
          set({
            when: context.definition.inputs[0]?.name ?? 0,
            yes: "#de5142",
            no: value,
          })
        }
      >
        按条件变色
      </Button>
    </>
  ) : (
    <>
      <FormulaField
        {...context}
        label="变色条件"
        value={value.when}
        set={(when) => set({ ...value, when })}
      />
      <Color
        label="满足时"
        value={value.yes}
        set={(yes) => set({ ...value, yes })}
      />
      <Color
        label="其他时候"
        value={value.no}
        set={(no) => set({ ...value, no })}
      />
      <Button color="gray" variant="ghost" onClick={() => set(value.no)}>
        恢复固定颜色
      </Button>
    </>
  );
}
function TextStyle({
  layer,
  update,
  item,
  ...context
}: Props<TextLayer | ShapeLayer> & { item?: DisplayItem }) {
  const size = (
    <FormulaField
      {...context}
      label="字号"
      value={
        layer.size ??
        item?.textSize ??
        shapeTextSize(
          item?.width ?? 0,
          item?.height ?? 0,
          layer.kind === "line",
        )
      }
      set={(size) => update({ ...layer, size })}
    />
  );
  const shape = layer.kind !== "text";
  return (
    <>
      {!shape && size}
      <details>
        <summary>{shape ? "文字样式" : "字色与粗细"}</summary>
        <div className="ds-stack">
          {shape && size}
          <Colors
            {...context}
            value={
              layer.color ??
              item?.textColor ??
              shapeTextColor(layer.kind === "line" ? undefined : item?.paint)
            }
            set={(color) => update({ ...layer, color })}
          />
          <label>
            <Checkbox
              checked={layer.bold !== false}
              onCheckedChange={(bold) => update({ ...layer, bold })}
            />{" "}
            粗体
          </label>
          {shape && (layer.size !== undefined || layer.color !== undefined) && (
            <Button
              color="gray"
              variant="ghost"
              onClick={() =>
                update({ ...layer, size: undefined, color: undefined })
              }
            >
              恢复自动字号和字色
            </Button>
          )}
        </div>
      </details>
    </>
  );
}
function Shape({ layer, update, ...context }: Props<ShapeLayer>) {
  return (
    <>
      <details>
        <summary>颜色与线条</summary>
        <div className="ds-stack">
          <Colors
            {...context}
            value={
              layer.kind === "line" ? (layer.stroke ?? layer.fill) : layer.fill
            }
            set={(fill) => {
              const next = { ...layer, fill };
              if (layer.kind === "line") delete next.stroke;
              update(next);
            }}
          />
          {layer.kind === "rect" && (
            <FormulaField
              {...context}
              label="圆角"
              value={layer.radius ?? 0}
              set={(radius) => update({ ...layer, radius })}
            />
          )}
          {layer.kind !== "line" && (
            <Color
              label="描边"
              value={layer.stroke ?? "none"}
              set={(stroke) => update({ ...layer, stroke })}
            />
          )}
          <FormulaField
            {...context}
            label="线宽"
            value={layer.thickness ?? 1}
            set={(thickness) => update({ ...layer, thickness })}
          />
        </div>
      </details>
    </>
  );
}

export function Appearance({
  layer,
  update,
  pick,
  images,
  openFrames,
  item,
  ...context
}: Props<DisplayObject> & PictureProps & { item?: DisplayItem }) {
  return (
    <>
      {layer.kind === "text" ? (
        <TextStyle {...context} layer={layer} update={update} />
      ) : (
        <>
          <div className="ds-pair">
            <FormulaField
              {...context}
              label={layer.kind === "line" ? "ΔX" : "宽"}
              value={layer.width}
              set={(width) => update({ ...layer, width })}
            />
            <FormulaField
              {...context}
              label={layer.kind === "line" ? "ΔY" : "高"}
              value={layer.height}
              set={(height) => update({ ...layer, height })}
            />
          </div>
          {layer.kind === "image" ? (
            <Picture
              {...context}
              layer={layer}
              update={update}
              pick={pick}
              images={images}
              openFrames={openFrames}
            />
          ) : (
            <>
              <Shape {...context} layer={layer} update={update} />
              {layer.content && (
                <TextStyle
                  {...context}
                  layer={layer}
                  update={update}
                  item={item}
                />
              )}
            </>
          )}
        </>
      )}
    </>
  );
}

export function Transform({ layer, update, ...context }: Props<DisplayObject>) {
  return (
    <>
      <Select
        label="定位点"
        value={layer.anchor ?? "center"}
        options={[
          { label: "中心", value: "center" },
          { label: "左端", value: "left" },
          { label: "右端", value: "right" },
          { label: "顶部", value: "top" },
          { label: "底部", value: "bottom" },
        ]}
        onChange={(anchor) => update({ ...layer, anchor: anchor as Anchor })}
      />
      <FormulaField
        {...context}
        label="旋转角度"
        value={layer.angle ?? 0}
        set={(angle) => update({ ...layer, angle })}
      />
      <FormulaField
        {...context}
        label="不透明度"
        value={layer.opacity ?? 1}
        set={(opacity) => update({ ...layer, opacity })}
      />
      {layer.kind === "image" && (
        <>
          {" "}
          <Select
            label="图片适应"
            value={layer.fit ?? "contain"}
            options={[
              { value: "contain", label: "等比适应" },
              { value: "cover", label: "等比裁切" },
              { value: "stretch", label: "拉伸" },
            ]}
            onChange={(fit) =>
              update({ ...layer, fit: fit as ImageLayer["fit"] })
            }
          />
          <label>
            <Checkbox
              checked={!!layer.flipX}
              onCheckedChange={(flipX) => update({ ...layer, flipX })}
            />{" "}
            水平翻转
          </label>
          <label>
            <Checkbox
              checked={!!layer.flipY}
              onCheckedChange={(flipY) => update({ ...layer, flipY })}
            />{" "}
            垂直翻转
          </label>
          <label>
            <Checkbox
              checked={!!layer.pixelated}
              onCheckedChange={(pixelated) => update({ ...layer, pixelated })}
            />{" "}
            保留像素边缘
          </label>
        </>
      )}
    </>
  );
}
