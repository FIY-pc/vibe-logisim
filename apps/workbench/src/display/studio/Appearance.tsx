import { X } from "lucide-react";
import { Button } from "../../design/ui";
import { Checkbox } from "../../shared/Checkbox";
import { Select } from "../../shared/Select";
import { IconButton } from "../../shared/IconButton";
import type {
  Anchor,
  DisplayObject,
  ImageLayer,
  Paint,
  ShapeLayer,
  TextLayer,
  Readout,
} from "./definition";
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
function ReadFormat({
  part,
  set,
}: {
  part: Readout;
  set: (p: Readout) => void;
}) {
  return (
    <details>
      <summary>读数格式</summary>
      <div className="ds-stack">
        <Select
          label="进制"
          value={String(part.base ?? 10)}
          options={[2, 8, 10, 16].map((n) => ({
            value: String(n),
            label: n + " 进制",
          }))}
          onChange={(base) =>
            set({ ...part, base: Number(base) as Readout["base"] })
          }
        />
        <DraftField
          label="最少位数"
          value={String(part.digits ?? 1)}
          set={(s) => set({ ...part, digits: Number(s) })}
        />
        <label>
          <Checkbox
            checked={!!part.signed}
            onCheckedChange={(signed) => set({ ...part, signed })}
          />{" "}
          有符号数
        </label>
      </div>
    </details>
  );
}
function Content({ layer, update, ...context }: Props<TextLayer>) {
  const parts = layer.content;
  const first = context.definition.inputs[0]?.name ?? 0;
  function append(part: TextLayer["content"][number]) {
    update({ ...layer, content: [...parts, part] });
  }
  return (
    <>
      {parts.map((part, i) => {
        function set(change: typeof part) {
          update({
            ...layer,
            content: parts.map((p, j) => (j === i ? change : p)),
          });
        }
        return (
          <div className="ds-part" key={i}>
            <div>
              {typeof part === "string" ? (
                <DraftField label="内容" value={part} set={set} />
              ) : "read" in part ? (
                <>
                  <FormulaField
                    {...context}
                    label="读数"
                    value={part.read}
                    set={(read) => set({ ...part, read })}
                  />
                  <ReadFormat part={part} set={set} />
                </>
              ) : (
                <div className="ds-stack">
                  <FormulaField
                    {...context}
                    label="文字条件"
                    value={part.when}
                    set={(when) => set({ ...part, when })}
                  />
                  <DraftField
                    label="满足时"
                    value={part.yes}
                    set={(yes) => set({ ...part, yes })}
                  />
                  <DraftField
                    label="其他时候"
                    value={part.no}
                    set={(no) => set({ ...part, no })}
                  />
                </div>
              )}
            </div>
            {parts.length > 1 && (
              <IconButton
                title={"移除第 " + (i + 1) + " 段"}
                icon={<X />}
                onClick={() =>
                  update({ ...layer, content: parts.filter((_, j) => j !== i) })
                }
              />
            )}
          </div>
        );
      })}
      <details>
        <summary>追加内容</summary>
        <div className="ds-wrap">
          <Button variant="soft" onClick={() => append("文字")}>
            文字
          </Button>
          <Button variant="soft" onClick={() => append({ read: first })}>
            读数
          </Button>
          <Button
            variant="soft"
            onClick={() => append({ when: first, yes: "是", no: "否" })}
          >
            条件文字
          </Button>
        </div>
      </details>
      <FormulaField
        {...context}
        label="字号"
        value={layer.size}
        set={(size) => update({ ...layer, size })}
      />
      <details>
        <summary>字色与粗细</summary>
        <div className="ds-stack">
          <Colors
            {...context}
            value={layer.color}
            set={(color) => update({ ...layer, color })}
          />
          <label>
            <Checkbox
              checked={layer.bold !== false}
              onCheckedChange={(bold) => update({ ...layer, bold })}
            />{" "}
            粗体
          </label>
        </div>
      </details>
    </>
  );
}
function Shape({ layer, update, ...context }: Props<ShapeLayer>) {
  return (
    <>
      <Select
        label="形状"
        value={layer.kind}
        options={[
          { value: "rect", label: "矩形" },
          { value: "ellipse", label: "椭圆" },
          { value: "line", label: "线段" },
        ]}
        onChange={(kind) => {
          const next = { ...layer, kind: kind as ShapeLayer["kind"] };
          if (kind !== "rect") delete next.radius;
          if (kind === "line") {
            if (next.stroke && next.stroke !== "none") next.fill = next.stroke;
            delete next.stroke;
          }
          update(next);
        }}
      />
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
  imageNumber,
  openFrames,
  ...context
}: Props<DisplayObject> & PictureProps) {
  return (
    <>
      {layer.kind === "text" ? (
        <Content {...context} layer={layer} update={update} />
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
              imageNumber={imageNumber}
              openFrames={openFrames}
            />
          ) : (
            <Shape {...context} layer={layer} update={update} />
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
