import { useRef, type RefObject } from "react";
import { Checkbox, Select } from "@radix-ui/themes";
import { TextArea } from "../design/ui";
import { fieldHistory } from "../shared/fieldHistory";
import type { inspectTable, TableSource } from "./parseLogicTable";

type Props = {
  source: TableSource;
  area: RefObject<HTMLTextAreaElement | null>;
  result?: ReturnType<typeof inspectTable>;
  width: number;
  invalid: boolean;
  hovering: boolean;
  update: (source: TableSource, inputType?: string) => void;
  onReplace: () => void;
  placeholder?: string;
};

export function LogicTableImport({
  area,
  source,
  result,
  width,
  invalid,
  hovering,
  update,
  onReplace,
  placeholder,
}: Props) {
  const count = result?.count ?? source.count;
  const header = result?.header ?? source.header;
  const replaceAll = useRef(false);
  return (
    <>
      <div className="logic-table-drop">
        <div className="logic-row">
          <label htmlFor="logic-paste">粘贴真值表</label>
          <span className="logic-note">或拖入 CSV / Excel 文件</span>
        </div>
        <TextArea
          id="logic-paste"
          ref={area}
          className={hovering ? "logic-paste logic-file-over" : "logic-paste"}
          {...fieldHistory}
          wrap="off"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          placeholder={
            placeholder ?? "A\tB\tY\n0\t0\tx\n0\t1\tx\n1\t0\tx\n1\t1\tx"
          }
          value={source.text}
          aria-invalid={invalid}
          onPaste={({ currentTarget }) => {
            replaceAll.current =
              currentTarget.selectionStart === 0 &&
              currentTarget.selectionEnd === currentTarget.value.length;
          }}
          onChange={(e) => {
            const text = e.target.value;
            const type = (e.nativeEvent as InputEvent).inputType;
            const replaced = replaceAll.current && type === "insertFromPaste";
            replaceAll.current = false;
            if (replaced) {
              onReplace();
              const control = e.currentTarget;
              requestAnimationFrame(() => {
                if (control.value === text) control.scrollTo(0, 0);
              });
            }
            if (!text || replaced) return update({ text }, type);
            // A successful parse locks its split. Incomplete rows while
            // typing a first table are not enough to infer a permanent split.
            update({ ...source, text }, type);
          }}
        />
      </div>
      {width > 1 && count !== 0 && (
        <div className="logic-row">
          <label className="logic-chips">
            <Checkbox
              checked={header}
              onCheckedChange={(header) =>
                update({ ...source, header: header === true })
              }
            />
            首行是表头
          </label>
          <div className="logic-chips">
            前
            <Select.Root
              value={count && count < width ? String(count) : ""}
              onValueChange={(value) =>
                update({
                  ...source,
                  header,
                  count: Number(value),
                })
              }
            >
              <Select.Trigger aria-label="输入列数" placeholder="选择" />
              <Select.Content>
                {Array.from({ length: Math.min(10, width - 1) }, (_, i) => (
                  <Select.Item key={i} value={String(i + 1)}>
                    {i + 1}
                  </Select.Item>
                ))}
              </Select.Content>
            </Select.Root>
            列为输入
          </div>
        </div>
      )}
    </>
  );
}

export function locateTableLine(
  control: HTMLTextAreaElement | null,
  line: number,
) {
  if (!control) return;
  const lines = control.value.split("\n");
  const start = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
  control.focus();
  control.setSelectionRange(start, start + lines[line - 1].length);
  control.scrollTop =
    (line - 1) * parseFloat(getComputedStyle(control).lineHeight) -
    control.clientHeight / 2;
}
