import { useState } from "react";
import { Button, IconButton } from "../design/ui";
import { ChevronLeft, ChevronRight, Undo2, Redo2 } from "lucide-react";
import type { LogicDraft } from "../generated/LogicDraft";

import { coverage, pastedColumns, type ColumnEdit } from "./logicTableDraft";

type Column = { name: string; column?: string };
const pageSize = 16;

export function LogicTable({
  draft,
  undo,
  redo,
  onChange,
  onError,
  review,
}: {
  draft: LogicDraft;
  undo?: () => void;
  redo?: () => void;
  onChange?: (edits: ColumnEdit[]) => void;
  onError?: (message: string) => void;
  review?: {
    specified: Column[];
    selectedRows: number[];
    show: (externalRow: number) => void;
  };
}) {
  const [page, setPage] = useState(0);
  const { inputs, outputs } = draft;
  const { total, free, specified } = coverage(draft);
  if (inputs.length > 10 || outputs.length > 8)
    return <p role="alert">支持至多 10 个输入和 8 个输出。</p>;
  if (!outputs.length)
    return <p className="muted">先填写输入和输出名称，再逐行指定真值。</p>;
  const rows = 2 ** inputs.length;
  const first = Math.min(page * pageSize, Math.max(0, rows - pageSize));
  const last = Math.min(first + pageSize, rows);
  function put(out: Column, i: number, value: string) {
    const text = out.column!;
    onChange?.([[out.name, text.slice(0, i) + value + text.slice(i + 1)]]);
  }
  return (
    <>
      <div className="logic-row">
        {onChange ? (
          <div className="logic-row">
            <span>
              已指定 {specified} / {total} 项
            </span>
            <IconButton
              aria-label="撤销表格修改"
              disabled={!undo}
              onClick={undo}
            >
              <Undo2 />
            </IconButton>
            <IconButton
              aria-label="重做表格修改"
              disabled={!redo}
              onClick={redo}
            >
              <Redo2 />
            </IconButton>
            {!!free && (
              <Button
                variant="soft"
                onClick={() =>
                  onChange(
                    outputs.map((out) => [
                      out.name,
                      out.column!.replace(/x/gi, "0"),
                    ]),
                  )
                }
              >
                将 x 全填 0
              </Button>
            )}
          </div>
        ) : (
          <span>综合后的真值（x 表示无关项）</span>
        )}
        {rows > pageSize && (
          <div className="logic-row">
            <IconButton
              aria-label="上一页真值"
              disabled={first === 0}
              onClick={() => setPage(first / pageSize - 1)}
            >
              <ChevronLeft />
            </IconButton>
            <span>
              {first + 1}–{last} / {rows}
            </span>
            <IconButton
              aria-label="下一页真值"
              disabled={last === rows}
              onClick={() => setPage(first / pageSize + 1)}
            >
              <ChevronRight />
            </IconButton>
          </div>
        )}
      </div>
      <div
        className="logic-table-scroll"
        tabIndex={0}
        role="region"
        aria-label="真值表数据"
      >
        <table className="logic-table">
          <thead>
            <tr>
              {[...inputs, ...outputs.map((o) => o.name)].map((label, i) => (
                <th
                  key={i}
                  scope="col"
                  className={i >= inputs.length ? "logic-output" : ""}
                >
                  {label}
                </th>
              ))}
              {review && <th scope="col">输入引脚</th>}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: last - first }, (_, r) => {
              const row = first + r;
              const example = review?.selectedRows.indexOf(row) ?? -1;
              const bits = inputs.length
                ? row.toString(2).padStart(inputs.length, "0")
                : "";
              return (
                <tr key={row}>
                  {Array.from(bits, (b, i) => (
                    <td key={i}>{b}</td>
                  ))}
                  {outputs.map((out, i) => {
                    const value = out.column![row];
                    return (
                      <td className="logic-output" key={i}>
                        {onChange ? (
                          <Button
                            variant={value === "1" ? "soft" : "ghost"}
                            color={value === "1" ? undefined : "gray"}
                            aria-label={`${out.name} 在 ${bits || "常量"} 时为 ${value}`}
                            onClick={() =>
                              put(
                                out,
                                row,
                                value === "1" ? "0" : value === "0" ? "x" : "1",
                              )
                            }
                            onKeyDown={(event) => {
                              if (
                                !event.ctrlKey &&
                                !event.metaKey &&
                                /^[01xX]$/.test(event.key)
                              ) {
                                event.preventDefault();
                                put(out, row, event.key.toLowerCase());
                              }
                            }}
                            onPaste={(event) => {
                              event.preventDefault();
                              try {
                                onChange(
                                  pastedColumns(
                                    event.clipboardData.getData("text"),
                                    rows,
                                    outputs.map((o) => o.name),
                                    i,
                                  ),
                                );
                              } catch (error) {
                                onError?.(
                                  error instanceof Error
                                    ? error.message
                                    : String(error),
                                );
                              }
                            }}
                          >
                            {value}
                          </Button>
                        ) : review?.specified[i].column?.[row].toLowerCase() ===
                          "x" ? (
                          "x → " + value
                        ) : (
                          value
                        )}
                      </td>
                    );
                  })}
                  {review && (
                    <td>
                      {example < 0 ? (
                        <span className="logic-note">不可达</span>
                      ) : (
                        <Button
                          variant="ghost"
                          aria-label={"试输入 " + (bits || "常量")}
                          onClick={() => review.show(example)}
                        >
                          试这行
                        </Button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {onChange && (
        <span className="logic-note">
          首个输入为高位。点击或按 0、1、x 修改，x 允许取 0 或 1。
          可粘贴完整一列，或从首列粘贴全部输出列（用制表符分隔，不含标题和输入）。
        </span>
      )}
    </>
  );
}
