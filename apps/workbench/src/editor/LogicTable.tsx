import { isComposing } from "../shared/shortcuts";
import type { useTableCursor } from "./useTableCursor";
import { fullText, tip } from "../shared/Tooltips";
import { Button, IconButton } from "../design/ui";
import { ChevronLeft, ChevronRight, Undo2, Redo2 } from "lucide-react";
import type { LogicDraft } from "../generated/LogicDraft";

import { coverage, pastedColumns, type ColumnEdit } from "./logicTableDraft";

type Column = { name: string; column?: string };

export function LogicTable({
  draft,
  undo,
  redo,
  onImport,
  onChange,
  onError,
  cursor,
  review,
}: {
  draft: LogicDraft;
  undo?: () => void;
  redo?: () => void;
  onImport?: () => void;
  onChange?: (edits: ColumnEdit[]) => void;
  onError?: (message: string) => void;
  cursor: ReturnType<typeof useTableCursor>;
  review?: {
    specified: Column[];
    selectedRows: number[];
    show: (externalRow: number) => void;
  };
}) {
  const { inputs, outputs } = draft;
  const { rows, first, last } = cursor;
  const { total, free, specified } = coverage(draft);
  if (inputs.length > 10 || outputs.length > 8)
    return <p role="alert">支持至多 10 个输入和 8 个输出。</p>;
  function put(out: Column, i: number, value: string) {
    const text = out.column!;
    if (text[i] === value) return;
    onChange?.([[out.name, text.slice(0, i) + value + text.slice(i + 1)]]);
  }
  return (
    <>
      <div className="logic-row logic-table-toolbar">
        {onChange ? (
          <div className="logic-row">
            {onImport && (
              <Button variant="soft" onClick={onImport}>
                粘贴整表
              </Button>
            )}
            <span>
              已指定 {specified} / {total} 项
            </span>
            <IconButton
              aria-label="撤销表格修改"
              disabled={!undo}
              onClick={(event) => {
                undo?.();
                cursor.afterAction(event);
              }}
            >
              <Undo2 />
            </IconButton>
            <IconButton
              aria-label="重做表格修改"
              disabled={!redo}
              onClick={(event) => {
                redo?.();
                cursor.afterAction(event);
              }}
            >
              <Redo2 />
            </IconButton>
            {(!!free || rows > 16) && (
              <Button
                variant="soft"
                disabled={!free}
                onClick={(event) => {
                  onChange(
                    outputs.map((out) => [
                      out.name,
                      out.column!.replace(/x/gi, "0"),
                    ]),
                  );
                  cursor.afterAction(event);
                }}
              >
                将 x 全填 0
              </Button>
            )}
          </div>
        ) : (
          <span>综合后的真值（x 表示无关项）</span>
        )}
        {(first > 0 || last < rows) && (
          <div className="logic-row logic-table-pages">
            <div className="logic-chips">
              <IconButton
                aria-label="上一页真值"
                disabled={first === 0}
                onClick={(event) => cursor.afterAction(event, -1)}
              >
                <ChevronLeft />
              </IconButton>
              <span>
                {first + 1}–{last} / {rows}
              </span>
              <IconButton
                aria-label="下一页真值"
                disabled={last === rows}
                onClick={(event) => cursor.afterAction(event, 1)}
              >
                <ChevronRight />
              </IconButton>
            </div>
            {onChange && (
              <span className="logic-cursor" aria-hidden>
                <span>第 {cursor.row + 1} 行</span>
                <code>
                  {cursor.row.toString(2).padStart(inputs.length, "0")}
                </code>
                <span>→</span>
                <code>{outputs[cursor.column].name}</code>
              </span>
            )}
          </div>
        )}
      </div>
      <div
        ref={cursor.frame}
        className="logic-table-scroll"
        tabIndex={onChange ? undefined : 0}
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
                  {onChange && i >= inputs.length ? (
                    <Button
                      variant="ghost"
                      aria-label={"选择 " + label + " 列"}
                      {...tip("定位到 " + label + " 第一行，可粘贴整列")}
                      onClick={() => cursor.go(0, i - inputs.length)}
                    >
                      <span className="logic-signal-name">{label}</span>
                    </Button>
                  ) : (
                    <span className="logic-signal-name" {...fullText(label)}>
                      {label}
                    </span>
                  )}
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
                            {...cursor.cell(row, i)}
                            variant="ghost"
                            color={value === "1" ? undefined : "gray"}
                            aria-label={`${out.name} 在 ${bits || "常量"} 时为 ${value}`}
                            onClick={() => {
                              cursor.go(row, i);
                              put(
                                out,
                                row,
                                value === "1" ? "0" : value === "0" ? "x" : "1",
                              );
                            }}
                            onKeyDown={(event) => {
                              if (isComposing(event.nativeEvent)) return;
                              if (
                                !event.altKey &&
                                !event.ctrlKey &&
                                !event.metaKey &&
                                /^[01xX]$/.test(event.key)
                              ) {
                                event.preventDefault();
                                put(out, row, event.key.toLowerCase());
                              } else cursor.navigate(event, row, i);
                            }}
                            onPaste={(event) => {
                              event.preventDefault();
                              try {
                                onChange(
                                  pastedColumns(
                                    event.clipboardData.getData("text"),
                                    inputs,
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
          方向键移格，按 0、1 或 x 修改。x 可取 0 或 1，首个输入为高位。
          点输出列名可粘贴整列。
        </span>
      )}
    </>
  );
}
