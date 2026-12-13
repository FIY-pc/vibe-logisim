import { Button } from "../design/ui";
import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicPreview } from "../generated/LogicPreview";

const bitAt = (row: number, n: number, i: number) => (row >> (n - i - 1)) & 1;

// Among assignments that change the requested output, keep as many of
// the user's current switches as possible. Break ties in binary order.
function closest(rows: number[], row: number, column: string) {
  const current = column[rows[row]];
  let next = -1,
    changes = Infinity;
  for (const [index, selected] of rows.entries()) {
    if (column[selected] === current) continue;
    let n = 0;
    for (let delta = index ^ row; delta; delta &= delta - 1) n++;
    if (n < changes) {
      next = index;
      changes = n;
    }
  }
  return next;
}

/** Read the host's checked rows. This never writes a file or operates a run. */
export function LogicInputs({
  draft,
  preview: { check, samples, functions },
  row,
  choose,
}: {
  draft: LogicDraft;
  preview: LogicPreview;
  row: number;
  choose: (row: number) => void;
}) {
  const pins = check.inputPins;
  const selected = samples.selectedRows[row];
  const internal = draft.inputs.flatMap((name, i) =>
    pins.includes(name)
      ? []
      : [name + " = " + bitAt(selected, draft.inputs.length, i)],
  );
  return (
    <div className="logic-try">
      <div className="logic-row">
        <strong>{pins.length ? "输入引脚" : "常量电路"}</strong>
        {!!pins.length && (
          <Button
            variant="ghost"
            color="gray"
            onClick={() => choose(0)}
            disabled={!row}
          >
            全部置 0
          </Button>
        )}
      </div>
      {!!pins.length && (
        <div className="logic-chips">
          {pins.map((name, i) => {
            const high = !!bitAt(row, pins.length, i);
            return (
              <Button
                key={name}
                aria-label={"切换输入 " + name}
                aria-pressed={high}
                color={high ? undefined : "gray"}
                variant={high ? "solid" : "soft"}
                onClick={() => choose(row ^ (1 << (pins.length - i - 1)))}
              >
                {name} <b>{Number(high)}</b>
              </Button>
            );
          })}
        </div>
      )}
      <div aria-live="polite" className="logic-group">
        {!!internal.length && <div>已有信号　{internal.join("，")}</div>}
        <div className="logic-driver-results">
          {functions.map((f, i) => {
            const bit = f.column[selected];
            const other = bit === "0" ? "1" : "0";
            const next = closest(samples.selectedRows, row, f.column);
            const free =
              draft.outputs[i].column?.[selected].toLowerCase() === "x";
            return (
              <div className="logic-row" key={f.name}>
                <strong>
                  {f.name} = {bit}
                  {free && <span className="logic-note">（无关项）</span>}
                </strong>
                {next >= 0 ? (
                  <Button
                    variant="soft"
                    aria-label={
                      "找一组让 " + f.name + " 为 " + other + " 的输入"
                    }
                    onClick={() => choose(next)}
                  >
                    找一组使它为 {other} 的输入
                  </Button>
                ) : (
                  <span className="logic-note">始终为 {bit}</span>
                )}
              </div>
            );
          })}
        </div>
        {!!check.preserved.length && (
          <div className="logic-group">
            <strong>原有输出 · 生成前 → 生成后</strong>
            <div className="logic-chips">
              {check.preserved.map((name, i) => {
                const bit = samples.preservedColumns[i][row];
                return (
                  <span key={name}>
                    {name}　{bit} → {bit}
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>
      <span className="logic-note">
        这里显示逐行核对结果。在图中查看时也不会影响画布仿真或文件。
      </span>
    </div>
  );
}
