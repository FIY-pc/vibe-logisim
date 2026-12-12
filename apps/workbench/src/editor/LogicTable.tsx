import { useState } from "react";
import { Button, IconButton } from "../design/ui";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { LogicDraft } from "../generated/LogicDraft";

type Column = { name: string; column?: string };
const pageSize = 16;

export function LogicTable({
  draft: { inputs, outputs },
  onChange,
  onError,
  review,
}: {
  draft: LogicDraft;
  onChange?: (name: string, value: string) => void;
  onError?: (message: string) => void;
  review?: {
    specified: Column[];
    selectedRows: number[];
    show: (externalRow: number) => void;
  };
}) {
  const [page, setPage] = useState(0);
  if (inputs.length > 10 || outputs.length > 8)
    return <p role="alert">支持至多 10 个输入和 8 个输出。</p>;
  if (!outputs.length)
    return <p className="muted">先填写输入和输出名称，再逐行指定真值。</p>;
  const rows = 2 ** inputs.length;
  const first = Math.min(page * pageSize, Math.max(0, rows - pageSize));
  const last = Math.min(first + pageSize, rows);
  function put(out: Column, i: number, value: string) {
    const text = out.column!;
    onChange?.(out.name, text.slice(0, i) + value + text.slice(i + 1));
  }
  return (
    <>
      <div className="logic-row">
        <span>
          {onChange
            ? "点击切换 1、0、x（无关项）"
            : "综合后的真值（x 表示无关项）"}
        </span>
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
                              const text = event.clipboardData
                                .getData("text")
                                .toLowerCase()
                                .replace(/\s/g, "");
                              if (text.length === rows && /^[01x]+$/.test(text))
                                onChange(out.name, text);
                              else
                                onError?.(
                                  `「${out.name}」需要 ${rows} 位，只能粘贴 0、1、x。`,
                                );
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
          首个输入为高位。选中一个格子，可键入 0、1、x，也可粘贴一整列。
        </span>
      )}
    </>
  );
}
