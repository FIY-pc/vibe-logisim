import { useRef, useState } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { CheckCircle2, Focus, Maximize, ZoomIn, ZoomOut } from "lucide-react";
import { Button, IconButton } from "../design/ui";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicDraft } from "../generated/LogicDraft";
import { LogicInputs } from "./LogicInputs";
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
  const frame = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  function focusAdded() {
    const box = frame.current,
      page = paper.current;
    if (!box || !page || !areas.length) return;
    const x = Math.min(...areas.map((r) => r.x));
    const y = Math.min(...areas.map((r) => r.y));
    const right = Math.max(...areas.map((r) => r.x + r.width));
    const bottom = Math.max(...areas.map((r) => r.y + r.height));
    const size = page.getBoundingClientRect();
    const level =
      zoom *
      Math.min(
        (box.clientWidth - 32) / (size.width * (right - x)),
        (box.clientHeight - 52) / (size.height * (bottom - y)),
      );
    setZoom(Math.max(1, Math.min(5, level)));
    requestAnimationFrame(() => {
      if (!page.isConnected) return;
      const current = page.getBoundingClientRect(),
        view = box.getBoundingClientRect();
      box.scrollBy(
        current.left -
          view.left +
          current.width * ((x + right) / 2) -
          box.clientWidth / 2,
        current.top -
          view.top +
          current.height * ((y + bottom) / 2) -
          box.clientHeight / 2 -
          14,
      );
    });
  }
  return (
    <div className="logic-picture" ref={frame}>
      <div
        className="logic-paper"
        ref={paper}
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
        {!!areas.length && (
          <IconButton
            aria-label="定位新增元件"
            {...tip("定位新增元件")}
            onClick={focusAdded}
          >
            <Focus />
          </IconButton>
        )}
        <IconButton
          aria-label="缩小预览"
          {...tip("缩小")}
          disabled={zoom <= 1}
          onClick={() => setZoom(Math.max(1, zoom / 1.5))}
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
          disabled={zoom >= 5}
          onClick={() => setZoom(Math.min(5, zoom * 1.5))}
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
  const [row, choose] = useState(0);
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
          <SegmentedControl.Item value="inputs">试输入</SegmentedControl.Item>
        </SegmentedControl.Root>
        {view === "values" ? (
          <Button variant="ghost" onClick={editTable} disabled={applying}>
            {table ? "修改真值表" : "用真值表修改"}
          </Button>
        ) : view === "inputs" ? null : (
          <span className="logic-note">
            {original ? "原有接线" : "框选新增元件"} · 引脚数字不表示仿真结果
          </span>
        )}
      </div>
      {view === "values" ? (
        <LogicTable
          draft={{ ...draft, outputs: functions }}
          review={{
            specified: draft.outputs,
            selectedRows: preview.samples.selectedRows,
            show: (index) => {
              choose(index);
              setView("inputs");
            },
          }}
        />
      ) : view === "inputs" ? (
        <LogicInputs
          preview={preview}
          draft={draft}
          row={row}
          choose={choose}
        />
      ) : (
        <LogicPicture
          image={original || preview.image}
          areas={original ? [] : preview.highlights}
        />
      )}
      <div className="logic-checked" role="status">
        {Object.keys(check.unreached).length > 0 ? (
          <div>
            已核对 {check.rows.toLocaleString()}{" "}
            组引脚输入，可达值一致。未触发的指定值：
            {Object.entries(check.unreached)
              .map(([name, count]) => name + " " + count + " 项")
              .join("、")}
            。
          </div>
        ) : (
          <div className="logic-success">
            <CheckCircle2 size={16} aria-hidden />
            {functions.map((f) => f.name).join("、")} 与规格一致 · 已验证{" "}
            {check.rows.toLocaleString()} 组引脚输入
          </div>
        )}
        {!!preview.sharedOutputs.length && (
          <div>
            共用输出 {preview.sharedOutputs.join("、")} ·
            修改信号源会影响后续逻辑
            {view === "values" && (
              <div className="logic-note">改用真值表生成会取消这些引用。</div>
            )}
          </div>
        )}
        {!!check.preserved.length && (
          <div>旧输出 {check.preserved.join("、")} 全部保持一致</div>
        )}
        {check.parents.map(({ circuit, rows, resolved }) => (
          <div key={circuit}>
            上层 {circuit} · 已核对 {rows.toLocaleString()} 组，原有确定值不变
            {!!resolved.length && "，补全 " + resolved.join("、") + " 的未定值"}
          </div>
        ))}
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
