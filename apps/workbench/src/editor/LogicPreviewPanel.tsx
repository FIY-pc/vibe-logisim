import { useState } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { CheckCircle2 } from "lucide-react";
import { Button } from "../design/ui";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicDraft } from "../generated/LogicDraft";
import { LogicInputs } from "./LogicInputs";
import { LogicTable } from "./LogicTable";
import { TrialPicture } from "./LogicPicture";
import type { LogicTarget } from "./store";

export function LogicPreviewPanel({
  target,
  preview,
  draft,
  editTable,
  applying,
  table,
}: {
  target: LogicTarget;
  preview: LogicPreview;
  draft: LogicDraft;
  editTable: () => void;
  applying: boolean;
  table: boolean;
}) {
  const [view, setView] = useState("after");
  const [row, choose] = useState(0);
  const { check, functions } = preview;
  const original = view === "before";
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
        ) : view === "inputs" ? (
          <Button variant="ghost" onClick={() => setView("after")}>
            在图中查看
          </Button>
        ) : (
          <span className="logic-note">
            {original ? "原有接线" : "框选新增元件"}
            {check.inputPins.length > 0 && " · 点图上输入引脚试算"}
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
        <TrialPicture
          target={target}
          preview={preview}
          before={original}
          row={row}
          choose={choose}
          disabled={applying}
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
