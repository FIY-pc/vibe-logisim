import { useState } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { CheckCircle2, Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { Button, IconButton } from "../design/ui";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicDraft } from "../generated/LogicDraft";
import { LogicTable } from "./LogicTable";
import { tip } from "../shared/Tooltips";

export function LogicPicture({
  image,
  areas = [],
}: {
  image: string;
  areas?: LogicPreview["highlights"];
}) {
  const [zoom, setZoom] = useState(1);
  const [ratio, setRatio] = useState(1);
  return (
    <div className="logic-picture">
      <div
        className="logic-paper"
        style={{ width: `min(${100 * zoom}cqw, ${100 * ratio * zoom}cqh)` }}
      >
        <img
          src={image}
          alt={areas.length ? "生成后的电路，已框出新增元件" : "原电路的静态图"}
          onLoad={({ currentTarget: img }) =>
            setRatio(img.naturalWidth / img.naturalHeight)
          }
        />
        {areas.map((r, index) => (
          <span
            key={index}
            aria-hidden
            style={{
              left: r.x * 100 + "%",
              top: r.y * 100 + "%",
              width: r.width * 100 + "%",
              height: r.height * 100 + "%",
            }}
          />
        ))}
      </div>
      <div className="logic-zoom">
        <IconButton
          aria-label="缩小预览"
          {...tip("缩小")}
          disabled={zoom <= 1}
          onClick={() => setZoom(zoom / 1.5)}
        >
          <ZoomOut />
        </IconButton>
        <IconButton
          aria-label="预览适合窗口"
          {...tip("适合窗口")}
          onClick={() => setZoom(1)}
        >
          <Maximize />
        </IconButton>
        <IconButton
          aria-label="放大预览"
          {...tip("放大")}
          disabled={zoom >= 4}
          onClick={() => setZoom(zoom * 1.5)}
        >
          <ZoomIn />
        </IconButton>
      </div>
    </div>
  );
}

export function LogicPreviewPanel({
  preview,
  draft,
  editTable,
  applying,
  table,
}: {
  preview: LogicPreview;
  draft: LogicDraft;
  editTable: () => void;
  applying: boolean;
  table: boolean;
}) {
  const [view, setView] = useState("after");
  const { check, functions } = preview;
  const original = view === "before" && preview.previousImage;
  return (
    <>
      <div className="logic-row">
        <SegmentedControl.Root
          aria-label="预览内容"
          value={view}
          onValueChange={setView}
        >
          {preview.previousImage && (
            <SegmentedControl.Item value="before">原图</SegmentedControl.Item>
          )}
          <SegmentedControl.Item value="after">生成后</SegmentedControl.Item>
          <SegmentedControl.Item value="values">真值表</SegmentedControl.Item>
        </SegmentedControl.Root>
        {view === "values" ? (
          <Button variant="ghost" onClick={editTable} disabled={applying}>
            {table ? "修改真值表" : "用真值表修改"}
          </Button>
        ) : (
          <span className="logic-note">
            {original ? "原有接线" : "框选新增元件"} · 静态图
          </span>
        )}
      </div>
      {view === "values" ? (
        <LogicTable draft={{ ...draft, outputs: functions }} />
      ) : (
        <LogicPicture
          image={original || preview.image}
          areas={original ? [] : preview.highlights}
        />
      )}
      <div className="logic-checked" role="status">
        <div className="logic-success">
          <CheckCircle2 size={16} aria-hidden />
          {functions.map((f) => f.name).join("、")} 与规格一致 · 已验证{" "}
          {check.rows.toLocaleString()} 组引脚输入
        </div>
        {!!check.preserved.length && (
          <div>旧输出 {check.preserved.join("、")} 全部保持一致</div>
        )}
        {check.reachableRows < 2 ** draft.inputs.length && (
          <div>
            所选信号可达 {check.reachableRows} / {2 ** draft.inputs.length}{" "}
            种组合，其余组合未在原图出现。
          </div>
        )}
        <div className="logic-note">
          新增 {preview.components} 个元件（{preview.gates} 个门、
          {preview.tunnels} 个隧道）和 {preview.wires} 段导线
        </div>
      </div>
    </>
  );
}
