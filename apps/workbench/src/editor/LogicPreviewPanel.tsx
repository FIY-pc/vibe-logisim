import { useState } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  TriangleAlert,
} from "lucide-react";
import { Button } from "../design/ui";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicDraft } from "../generated/LogicDraft";
import { coverage } from "./logicTableDraft";
import { LogicInputs } from "./LogicInputs";
import { useTableCursor } from "./useTableCursor";
import { LogicTable } from "./LogicTable";
import { TrialPicture } from "./LogicPicture";
import type { LogicTarget } from "./store";

function shortList(labels: string[], noun: string) {
  const text = labels.join("、");
  return text.length <= 24 ? text : labels.length + " " + noun;
}

function Verification({
  preview,
  draft,
  blank,
}: {
  preview: LogicPreview;
  draft: LogicDraft;
  blank: boolean;
}) {
  const { check } = preview;
  return (
    <div className="logic-verification">
      <section>
        <h3>核对范围</h3>
        <p>
          已遍历 {check.rows.toLocaleString()} 组引脚输入
          {check.inputPins.length
            ? " · " + check.inputPins.join("、")
            : "（常量）"}
        </p>
        {!!check.preserved.length && (
          <p>旧输出 {check.preserved.join("、")} 在各组输入下均未改变。</p>
        )}
        {check.parents.map(({ circuit, rows, resolved }) => (
          <p key={circuit}>
            上层 {circuit} · {rows.toLocaleString()} 组输入中，原有确定值不变
            {!!resolved.length && "，补全 " + resolved.join("、") + " 的未定值"}
            。
          </p>
        ))}
      </section>
      <section>
        <h3>综合结果</h3>
        {blank && !!check.inputPins.length && (
          <p>新建输入 {check.inputPins.join("、")}</p>
        )}
        {preview.functions.map((fn, i) => (
          <div key={fn.name} className="logic-formula">
            <code>
              {fn.name} = {fn.expression}
            </code>
            {!!draft.outputs[i]?.expression &&
              draft.outputs[i].expression !== fn.expression && (
                <span className="logic-note">
                  原式　{fn.name} = {draft.outputs[i].expression}
                </span>
              )}
          </div>
        ))}
        <p>
          新增 {preview.components} 个元件（{preview.gates} 个门、
          {preview.tunnels} 个隧道）和 {preview.wires} 段导线
        </p>
      </section>
    </div>
  );
}

export function LogicPreviewPanel({
  target,
  preview,
  view,
  setView,
  draft,
  editTable,
  different,
  applying,
  table,
}: {
  target: LogicTarget;
  view: string;
  setView: (tab: string) => void;
  preview: LogicPreview;
  draft: LogicDraft;
  editTable: () => void;
  different: boolean;
  applying: boolean;
  table: boolean;
}) {
  const [row, choose] = useState(0);
  const { check, functions } = preview;
  const values = { ...draft, outputs: functions };
  const cursor = useTableCursor(values);
  const { free, total, specified } = coverage(draft);
  const original = view === "before";
  const overview = view === "after";
  const missing = Object.entries(check.unreached);
  const limited = check.reachableRows < 2 ** draft.inputs.length;
  const verified = !free && !missing.length && !limited;
  const changedParents = check.parents.filter((p) => p.resolved.length);
  const names = functions.map((f) => f.name);
  return (
    <>
      <div className="logic-checked" role="status">
        <div className="logic-row logic-review-heading">
          <div className={verified ? "logic-success" : "logic-partial"}>
            {verified ? (
              <CheckCircle2 size={17} aria-hidden />
            ) : (
              <TriangleAlert size={17} aria-hidden />
            )}
            <span>
              {verified
                ? `${shortList(names, "路输出")} 与要求一致`
                : "可达且已指定的值一致"}
              {!!check.preserved.length &&
                " · " + shortList(check.preserved, "路旧输出") + " 保持不变"}
              {!!check.parents.length &&
                " · 已核对 " + check.parents.length + " 个上层电路"}
            </span>
          </div>
          {overview && preview.previousImage && (
            <span className="logic-note logic-legend">
              蓝框为新增元件{!!preview.inputAreas.length && " · 点输入试算"}
            </span>
          )}
          <Button
            variant="ghost"
            aria-expanded={!overview}
            onClick={() => setView(overview ? "verification" : "after")}
          >
            {overview ? "详情与试算" : "返回生成图"}
            {overview ? <ChevronDown aria-hidden /> : <ChevronUp aria-hidden />}
          </Button>
        </div>
        {(different ||
          free > 0 ||
          missing.length > 0 ||
          limited ||
          !!preview.sharedOutputs.length ||
          !!changedParents.length) && (
          <div className="logic-caution logic-review-limits">
            {different && <div>本次使用表达式，与真值表草稿不同。</div>}
            {!!free && (
              <div>
                仅指定 {specified} / {total} 项，其余 {free} 个 x 可取 0 或 1。
                <Button variant="ghost" onClick={editTable} disabled={applying}>
                  修改指定值
                </Button>
              </div>
            )}
            {!!missing.length && (
              <div>
                以下指定值未触发，尚未验证　
                {missing
                  .map(([name, count]) => name + " " + count + " 项")
                  .join("、")}
              </div>
            )}
            {limited && (
              <div>
                原图中所选信号只能产生 {check.reachableRows} /{" "}
                {2 ** draft.inputs.length} 种组合。
              </div>
            )}
            {!!preview.sharedOutputs.length && (
              <div>
                共用输出 {preview.sharedOutputs.join("、")}
                。修改信号源会影响后续逻辑。
                {view === "values" && "改用真值表生成会取消这些引用。"}
              </div>
            )}
            {changedParents.map(({ circuit, resolved }) => (
              <div key={circuit}>
                上层 {circuit} 的 {resolved.join("、")} 将补全原来的未定值。
              </div>
            ))}
          </div>
        )}
      </div>
      {!overview && (
        <div className="logic-row">
          <SegmentedControl.Root
            aria-label="预览内容"
            value={view}
            onValueChange={setView}
          >
            {preview.previousImage && (
              <SegmentedControl.Item value="before">原图</SegmentedControl.Item>
            )}
            <SegmentedControl.Item value="verification">
              检查详情
            </SegmentedControl.Item>
            <SegmentedControl.Item value="values">真值表</SegmentedControl.Item>
            <SegmentedControl.Item value="inputs">试输入</SegmentedControl.Item>
          </SegmentedControl.Root>
          {view === "values" && (
            <Button variant="ghost" onClick={editTable} disabled={applying}>
              {table
                ? "修改真值表"
                : different
                  ? "用预览值替换表格草稿"
                  : "用真值表修改"}
            </Button>
          )}
          {view === "inputs" && (
            <Button variant="ghost" onClick={() => setView("after")}>
              在图中查看
            </Button>
          )}
          {original && <span className="logic-note">相同输入下的原电路</span>}
        </div>
      )}
      {view === "verification" && (
        <Verification
          preview={preview}
          draft={draft}
          blank={!preview.previousImage}
        />
      )}
      {view === "values" ? (
        <LogicTable
          draft={values}
          cursor={cursor}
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
    </>
  );
}
