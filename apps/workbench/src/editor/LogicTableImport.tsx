import { useRef } from "react";
import { Checkbox, Select } from "@radix-ui/themes";
import { Button, TextArea } from "../design/ui";
import { fieldHistory } from "../shared/fieldHistory";
import type { inspectTable, TableSource } from "./parseLogicTable";

type Props = {
  source: TableSource;
  result?: ReturnType<typeof inspectTable>;
  update: (source: TableSource) => void;
};

export function LogicTableImport({ source, result, update }: Props) {
  const area = useRef<HTMLTextAreaElement>(null);
  const replaceAll = useRef(false);
  function locate(line: number) {
    const control = area.current;
    if (!control) return;
    const lines = control.value.split("\n");
    const start = lines
      .slice(0, line - 1)
      .reduce((n, s) => n + s.length + 1, 0);
    control.focus();
    control.setSelectionRange(start, start + lines[line - 1].length);
    control.scrollTop =
      (line - 1) * parseFloat(getComputedStyle(control).lineHeight) -
      control.clientHeight / 2;
  }
  return (
    <>
      <div className="logic-row">
        <label htmlFor="logic-paste">粘贴真值表</label>
        <span className="logic-note">Excel 选区、CSV 或空格分列</span>
      </div>
      <TextArea
        id="logic-paste"
        ref={area}
        className="logic-paste"
        {...fieldHistory}
        wrap="off"
        spellCheck={false}
        autoCorrect="off"
        autoCapitalize="off"
        placeholder={
          "A   B   S   C\n0   0   0   0\n0   1   1   0\n1   0   1   0\n1   1   0   1"
        }
        value={source.text}
        aria-invalid={!!result?.line}
        onPaste={({ currentTarget }) => {
          replaceAll.current =
            currentTarget.selectionStart === 0 &&
            currentTarget.selectionEnd === currentTarget.value.length;
        }}
        onChange={(e) => {
          const text = e.target.value;
          const replaced =
            replaceAll.current &&
            (e.nativeEvent as InputEvent).inputType === "insertFromPaste";
          replaceAll.current = false;
          if (!text || replaced) return update({ text });
          // Once there is a plausible table, editing its rows must not
          // silently turn an input into an output (e.g. deleting half).
          const next = { ...source, text };
          if (result?.count && result.count < result.width)
            next.count = result.count;
          update(next);
        }}
      />
      {result ? (
        <>
          {result.width > 1 && (
            <div className="logic-row">
              <label className="logic-chips">
                <Checkbox
                  checked={result.header}
                  onCheckedChange={(header) =>
                    update({ ...source, header: header === true })
                  }
                />
                首行是表头
              </label>
              <div className="logic-chips">
                前
                <Select.Root
                  value={
                    result.count && result.count < result.width
                      ? String(result.count)
                      : ""
                  }
                  onValueChange={(value) =>
                    update({
                      ...source,
                      header: result.header,
                      count: Number(value),
                    })
                  }
                >
                  <Select.Trigger aria-label="输入列数" placeholder="选择" />
                  <Select.Content>
                    {Array.from(
                      { length: Math.min(10, result.width - 1) },
                      (_, i) => (
                        <Select.Item key={i} value={String(i + 1)}>
                          {i + 1}
                        </Select.Item>
                      ),
                    )}
                  </Select.Content>
                </Select.Root>
                列为输入
              </div>
            </div>
          )}
          {result.error ? (
            <div className="logic-row">
              <span role="alert">{result.error}</span>
              {!!result.line && (
                <Button variant="ghost" onClick={() => locate(result.line)}>
                  定位原文
                </Button>
              )}
            </div>
          ) : (
            <span className="logic-success" role="status">
              {!result.header && "无表头 · "}
              {result.rows} 组输入齐全 · 请确认名称和顺序
            </span>
          )}
        </>
      ) : (
        <span className="logic-note">输入列在左，输出列在右。可带表头。</span>
      )}
    </>
  );
}
