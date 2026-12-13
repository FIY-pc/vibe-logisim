import { useState } from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  LocateFixed,
  Play,
} from "lucide-react";
import { Button, IconButton } from "../design/ui";
import type { LogicComparison } from "../generated/LogicComparison";

const bit = (row: number, count: number, index: number) =>
  (row >> (count - index - 1)) & 1;

export function LogicComparePanel({
  inputs,
  comparison,
  locate,
  replay,
  replayHint,
  playing,
}: {
  inputs: string[];
  comparison: LogicComparison;
  locate?: (id: string) => void;
  replay?: (row: number) => void;
  replayHint: string;
  playing: boolean;
}) {
  const { inputPins, selectedRows, failures, reachableRows, outputs } =
    comparison;
  const [index, setIndex] = useState(0);
  const total = selectedRows.length;
  const row = failures[index];
  const firstFailure =
    row === undefined
      ? undefined
      : outputs.find(
          (o) => o.expected[row] !== "x" && o.expected[row] !== o.actual[row],
        );
  const unseen = outputs.filter((o) => !o.checked).map((o) => o.name);
  const untested = Object.entries(comparison.unreached);
  const free = Object.values(comparison.unconstrained).reduce(
    (n, count) => n + count,
    0,
  );
  const signals = inputs.flatMap((name, i) =>
    inputPins.includes(name) || row === undefined
      ? []
      : [name + " = " + bit(selectedRows[row], inputs.length, i)],
  );
  return (
    <div className="logic-comparison logic-group">
      <div role="status">
        {failures.length ? (
          <strong className="logic-mismatch">
            {total.toLocaleString()} 组输入中有{" "}
            {failures.length.toLocaleString()} 组不符
          </strong>
        ) : unseen.length ? (
          <strong>部分要求无法核对</strong>
        ) : untested.length || comparison.feedback ? (
          <strong>
            独立核对的可达值一致 · 遍历 {total.toLocaleString()} 组输入
          </strong>
        ) : free ? (
          <strong>
            已指定的值均一致 · 遍历 {total.toLocaleString()} 组输入
          </strong>
        ) : (
          <span className="logic-success">
            <CheckCircle2 size={16} aria-hidden />
            所选输出与要求一致 · 遍历 {total.toLocaleString()} 组输入
          </span>
        )}
        {free > 0 && (
          <div className="logic-caution">
            表中 {free} 个 x 可取 0 或 1，不计入核对。
          </div>
        )}
      </div>
      {comparison.feedback && (
        <div className="logic-caution">
          可能存在反馈回路。核对时每组输入均从初始状态开始，连续操作时的结果可能不同。
        </div>
      )}
      {unseen.length > 0 && (
        <span>
          没有输入能触发 {unseen.join("、")} 的指定值。请检查输入组合和无关项。
        </span>
      )}
      {untested.length > 0 && (
        <span>
          以下指定值未触发，尚未验证　
          {untested
            .map(([name, count]) => name + " " + count + " 项")
            .join("、")}
          。
        </span>
      )}
      {row !== undefined && (
        <section
          className="logic-group"
          aria-label="不符的输入"
          aria-live="polite"
        >
          <div className="logic-row">
            <strong>
              反例 {index + 1} / {failures.length}
              {firstFailure && (
                <span
                  className="logic-mismatch"
                  style={{ marginInlineStart: "var(--space-3)" }}
                >
                  {firstFailure.name} 期望 {firstFailure.expected[row]}，实际{" "}
                  {firstFailure.actual[row]}
                </span>
              )}
            </strong>
            {failures.length > 1 && (
              <div className="logic-chips">
                <IconButton
                  aria-label="上一个反例"
                  disabled={playing || !index}
                  onClick={() => setIndex(index - 1)}
                >
                  <ChevronLeft />
                </IconButton>
                <IconButton
                  aria-label="下一个反例"
                  disabled={playing || index + 1 === failures.length}
                  onClick={() => setIndex(index + 1)}
                >
                  <ChevronRight />
                </IconButton>
              </div>
            )}
          </div>
          {inputPins.length > 0 && (
            <div className="logic-chips">
              {inputPins.map((name, i) => {
                const value = bit(row, inputPins.length, i);
                return (
                  <span
                    className="logic-assignment"
                    data-high={!!value}
                    key={name}
                  >
                    {name} = {value}
                  </span>
                );
              })}
            </div>
          )}
          {signals.length > 0 && <span>已有信号　{signals.join("，")}</span>}
          {inputPins.length > 0 && (
            <div className="logic-row">
              <Button
                variant="soft"
                disabled={!replay || !!replayHint}
                onClick={() => replay?.(row)}
              >
                <Play size={14} aria-hidden />
                {playing ? "正在设置输入…" : "在画布上重现"}
              </Button>
              <span className="logic-note">
                {replayHint || "将这一组值送入仿真"}
              </span>
            </div>
          )}
        </section>
      )}
      <div className="logic-table-scroll">
        <table className="logic-table" aria-label="已有输出核对结果">
          <thead>
            <tr>
              <th>输出</th>
              {row !== undefined && (
                <>
                  <th>期望</th>
                  <th>实际</th>
                </>
              )}
              <th>已核对</th>
              <th>不符</th>
            </tr>
          </thead>
          <tbody>
            {outputs.map((o) => {
              const failed =
                row !== undefined &&
                o.expected[row] !== "x" &&
                o.expected[row] !== o.actual[row];
              return (
                <tr
                  key={o.name}
                  className={failed ? "logic-mismatch" : undefined}
                >
                  <td>
                    <Button
                      variant="ghost"
                      aria-label={"在电路中选中 " + o.name}
                      disabled={!locate}
                      onClick={() => locate?.(o.component)}
                    >
                      <LocateFixed size={14} aria-hidden />
                      {o.name}
                    </Button>
                  </td>
                  {row !== undefined && (
                    <>
                      <td>
                        {o.expected[row] === "x" ? "不限制" : o.expected[row]}
                      </td>
                      <td>{o.actual[row]}</td>
                    </>
                  )}
                  <td>{o.checked}</td>
                  <td>{o.mismatches}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {reachableRows < 2 ** inputs.length && (
        <span className="logic-note">
          所选信号可达 {reachableRows} / {2 ** inputs.length} 种组合。
        </span>
      )}
      <span className="logic-note">
        点击输出名在电路中定位。
        {outputs.some((o) => /[xE]/.test(o.actual)) &&
          "实际值 x 表示未定，E 表示错误。"}
      </span>
    </div>
  );
}
