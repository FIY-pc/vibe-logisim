import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button, IconButton, TextField } from "../design/ui";
import type { CheckEngine } from "../../../../sdk/typescript/index.ts";
import { Checkbox } from "../shared/Checkbox";
import { Select } from "../shared/Select";
import { workbench } from "../shared/transport";
import { CheckEngineChoice } from "./CheckEngineChoice";
import { sequence, wave, windowSize, type TraceResult } from "./traceInputs";
import type { Pin, Target } from "./VectorCheck";
import { Waveform } from "./Waveform";

type Props = { inputs: Pin[]; outputs: Pin[]; target: Target };
type Schedule = Exclude<ReturnType<typeof sequence>, string>;

export function TraceCheck({ target, inputs, outputs }: Props) {
  const clocks = inputs.filter((p) => p.width === 1);
  const [clock, choose] = useState(
    () => clocks.find((p) => /^(clk|clock|时钟)$/i.test(p.name))?.id ?? "-",
  );
  const clockAt = inputs.findIndex((p) => p.id === clock);
  const [engine, select] = useState<CheckEngine>("auto");
  const [rows, edit] = useState(() => [inputs.map(() => "0")]);
  const [end, setEnd] = useState("8");
  const [selected, watch] = useState(() => outputs.slice(0, 24));
  const [submitted, submit] = useState<Schedule>();
  const table = useRef<HTMLDivElement>(null);
  const run = useRef<HTMLFormElement>(null);
  const schedule = sequence(inputs, rows, clock, Number(end));
  const problem = !selected.length
    ? "请选择要观察的输出。"
    : typeof schedule === "string"
      ? schedule
      : "";

  function update(next: string[][]) {
    if (next.length > rows.length) {
      if (Number(end) < next.length - 1) setEnd(String(next.length - 1));
      requestAnimationFrame(() => {
        if (table.current) table.current.scrollTop = table.current.scrollHeight;
      });
    }
    edit(next);
  }
  function change(tick: number, index: number, value: string) {
    update(
      rows.map((row, i) =>
        i !== tick ? row : row.map((s, j) => (j === index ? value : s)),
      ),
    );
  }
  if (submitted)
    return (
      <>
        <div className="vector-line">
          <div className="vector-pages">
            <Button
              autoFocus
              variant="outline"
              onClick={() => {
                submit(undefined);
                requestAnimationFrame(() =>
                  (
                    table.current?.querySelector<HTMLElement>("button,input") ??
                    run.current?.querySelector("input")
                  )?.focus(),
                );
              }}
            >
              编辑输入
            </Button>
            <span className="muted">
              {inputs.length > 0 && `${rows.length} 步输入 · `}tick 0–
              {submitted.ticks}
            </span>
          </div>
          <CheckEngineChoice value={engine} onChange={select} />
        </div>
        <TraceOutput
          key={engine}
          schedule={submitted}
          engine={engine}
          target={target}
          inputs={inputs}
          outputs={selected}
        />
      </>
    );
  const last = rows[rows.length - 1];
  return (
    <>
      <div className="vector-line">
        <span className="muted">从初始状态连续运行，不影响当前仿真。</span>
        <CheckEngineChoice value={engine} onChange={select} />
      </div>
      {inputs.length > 0 && (
        <>
          <div className="vector-line">
            <span>单击切换 0 / 1，总线填十六进制数。</span>
            {!!clocks.length && (
              <div className="vector-pages">
                时钟输入
                <Select
                  label="时钟输入"
                  value={clock}
                  options={[
                    { value: "-", label: "不指定" },
                    ...clocks.map((p) => ({ value: p.id, label: p.name })),
                  ]}
                  onChange={choose}
                />
              </div>
            )}
          </div>
          <div
            className="vector-rows trace-inputs"
            ref={table}
            role="region"
            aria-label="输入时序"
          >
            <table>
              <thead>
                <tr>
                  <th scope="col">tick</th>
                  {inputs.map((p) => (
                    <th key={p.id} scope="col">
                      {p.name}
                    </th>
                  ))}
                  <th scope="col" aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, tick) => (
                  <tr key={tick}>
                    <th scope="row">{tick}</th>
                    {inputs.map(({ id, width, name }, j) => {
                      const label = `第 ${tick} 步 ${name}`;
                      return (
                        <td key={id}>
                          {width === 1 ? (
                            <Button
                              type="button"
                              aria-label={label}
                              aria-pressed={row[j] === "1"}
                              variant={row[j] === "1" ? "solid" : "outline"}
                              color={row[j] === "1" ? undefined : "gray"}
                              onClick={() =>
                                change(tick, j, row[j] === "1" ? "0" : "1")
                              }
                            >
                              {row[j]}
                            </Button>
                          ) : (
                            <TextField.Root
                              value={row[j]}
                              aria-label={label}
                              style={{
                                width:
                                  Math.max(4, Math.ceil(width / 4) + 3) + "em",
                              }}
                              spellCheck={false}
                              autoComplete="off"
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => change(tick, j, e.target.value)}
                            />
                          )}
                        </td>
                      );
                    })}
                    <td>
                      {tick > 0 && (
                        <IconButton
                          aria-label={`删除第 ${tick} 步`}
                          onClick={() =>
                            update(rows.filter((_, i) => i !== tick))
                          }
                        >
                          <Trash2 />
                        </IconButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="vector-line">
            <div className="vector-pages">
              <Button
                variant="soft"
                disabled={rows.length >= 10001}
                onClick={() => update([...rows, last.slice()])}
              >
                <Plus />
                添加一步
              </Button>
              {clockAt >= 0 && (
                <Button
                  variant="outline"
                  disabled={rows.length >= 10000}
                  onClick={() =>
                    update([
                      ...rows,
                      last.map((s, i) =>
                        i === clockAt ? (s === "1" ? "0" : "1") : s,
                      ),
                      last.slice(),
                    ])
                  }
                >
                  添加时钟周期
                </Button>
              )}
            </div>
            <span className="muted">
              {clockAt >= 0
                ? "每步按列更新，时钟输入最后切换。"
                : "每步先推进内置时钟，再按列更新。"}
            </span>
          </div>
        </>
      )}
      {outputs.length > 24 && (
        <details>
          <summary>观察输出（已选 {selected.length} / 24）</summary>
          <div className="trace-options">
            {outputs.map((p) => {
              const on = selected.some((s) => s.id === p.id);
              return (
                <label key={p.id}>
                  <Checkbox
                    checked={on}
                    disabled={!on && selected.length >= 24}
                    onCheckedChange={(v) => {
                      watch(
                        v
                          ? [...selected, p]
                          : selected.filter((s) => s.id !== p.id),
                      );
                    }}
                  />
                  {p.name}
                </label>
              );
            })}
          </div>
        </details>
      )}
      <form
        ref={run}
        className="vector-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && typeof schedule !== "string") submit(schedule);
        }}
      >
        <label className="vector-pages">
          运行至 tick
          <TextField.Root
            type="number"
            aria-label="结束 tick"
            required
            min={Math.max(1, rows.length - 1)}
            max={10000}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
        {inputs.length > 0 && (
          <span className="muted">后续沿用最后一行输入。</span>
        )}
        <Button type="submit" disabled={!!problem}>
          查看波形
        </Button>
      </form>
      {problem && (
        <span role="alert" className="dialog-error">
          {problem}
        </span>
      )}
    </>
  );
}

function TraceOutput({
  engine,
  schedule,
  target,
  inputs,
  outputs,
}: Props & { engine: CheckEngine; schedule: Schedule }) {
  const [result, show] = useState<TraceResult>();
  const [error, fail] = useState("");
  const [page, turn] = useState(0);
  useEffect(() => {
    let active = true;
    show(undefined);
    fail("");
    turn(0);
    void workbench
      .circuit(target, target.circuit)
      .trace({
        pin_names: target.pin_names,
        engine,
        ticks: schedule.ticks,
        inputs: schedule.inputs,
        events: schedule.events,
        buttons: [],
        watches: outputs.map((p) => ({
          component: p.id,
          port: 0,
          name: p.name,
        })),
      })
      .then((r) => {
        if (active) show(r);
      })
      .catch((e) => {
        if (active) fail(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [engine, schedule, target, outputs]);
  if (error)
    return (
      <span role="alert" className="dialog-error">
        {error}
      </span>
    );
  if (!result) return <span role="status">正在计算时序…</span>;
  const trace = wave(result, schedule.values, inputs, outputs, page);
  const labels = Object.fromEntries(
    [...outputs, ...inputs].map((p) => [p.id + ":0", p.name]),
  );
  const count = result.samples.length;
  return (
    <div className="trace-output">
      <div className="vector-line">
        <span role="status">
          {result.engine === "rust"
            ? "Rust"
            : `原版 ${result.runtime.runtimeVersion}`}
          {result.fallbackReason && ` · ${result.fallbackReason}`}
        </span>
        {count > windowSize && (
          <div className="vector-pages">
            <IconButton
              aria-label="上一段波形"
              disabled={!page}
              onClick={() => turn(page - 1)}
            >
              <ChevronLeft />
            </IconButton>
            tick {page * windowSize}–
            {page * windowSize + trace.samples.length - 1}
            <IconButton
              aria-label="下一段波形"
              disabled={(page + 1) * windowSize >= count}
              onClick={() => turn(page + 1)}
            >
              <ChevronRight />
            </IconButton>
          </div>
        )}
      </div>
      {!result.completed && (
        <p role="alert" className="dialog-error">
          电路在 tick {result.samples.at(-1)?.tick} 振荡，后续未计算。
        </p>
      )}
      <Waveform
        trace={trace}
        labels={labels}
        stimuli={new Set(inputs.map((p) => p.id + ":0"))}
      />
    </div>
  );
}
