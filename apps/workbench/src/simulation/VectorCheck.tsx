import { useEffect, useState } from "react";
import { Tabs } from "@radix-ui/themes";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, IconButton, TextField } from "../design/ui";
import type { ConnectionFocus } from "../editor/connectivity";
import type { CheckEngine } from "../generated/CheckEngine";
import type { Circuit, Document } from "../shared/types";
import { Checkbox } from "../shared/Checkbox";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import { command } from "../shared/transport";
import { CheckEngineChoice } from "./CheckEngineChoice";
import { TraceCheck } from "./TraceCheck";
import "./VectorCheck.css";

export type Target = { id: string; revision: string; circuit: string };
export type Pin = { id: string; name: string; width: number };
type Check = {
  engine: "rust" | "compatibility";
  runtime: { runtimeVersion: string };
  fallbackReason?: string;
  rows: {
    inputs: Record<string, number>;
    outputs: Record<string, { bits: string }>;
    oscillating: boolean;
  }[];
};

async function pinsOf(target: Target, circuit: Circuit) {
  const components = circuit.components
    .filter((c) => c.library !== null && c.name === "Pin")
    .map((c) => c.id);
  if (!components.length) throw new Error("请先放置输入和输出引脚。");
  const { focus } = await command<{ focus: ConnectionFocus }>({
    op: "connections",
    ...target,
    components,
    wires: [],
  });
  const pins = focus.components.filter((c) => !c.partial);
  if (pins.length !== components.length)
    throw new Error("引脚已改变，请重新打开。");
  const inputs: Pin[] = [],
    outputs: Pin[] = [];
  const names = new Set<string>();
  for (const pin of pins) {
    const name = pin.selector?.label;
    if (!name?.trim() || names.has(name)) {
      const { x, y } = pin.location;
      throw new Error(
        `请为 (${x}, ${y}) 的引脚设置${name?.trim() ? "不重复的" : ""}标签。`,
      );
    }
    names.add(name);
    const { direction, width } = pin.ends[0] ?? {};
    if (
      !width ||
      width > 32 ||
      (direction !== "input" && direction !== "output")
    )
      throw new Error(`无法确定引脚 ${name} 的方向或位宽。`);
    // A circuit input drives the internal net.
    (direction === "output" ? inputs : outputs).push({
      id: pin.componentId,
      name,
      width,
    });
  }
  if (!outputs.length) throw new Error("请先放置输出引脚。");
  if (inputs.length > 256) throw new Error("批量仿真最多支持 256 个输入引脚。");
  return { inputs, outputs };
}

type Pins = Awaited<ReturnType<typeof pinsOf>>;

function varyingBits(pins: Pin[], patterns: string[]) {
  const count = patterns.join("").split("?").length - 1;
  const invalid = pins.find(
    ({ width }, i) =>
      patterns[i].length !== width || /[^01?]/.test(patterns[i]),
  );
  if (invalid)
    return `${invalid.name} 需要 ${invalid.width} 位，只能填 0、1 或 ?。`;
  if (count > 10) return "最多同时变化 10 位，请把部分 ? 固定为 0 或 1。";
  return count;
}

function combinations(pins: Pin[], patterns: string[], count: number) {
  return Array.from({ length: 2 ** count }, (_, row) => {
    let remaining = count;
    const inputs = Object.fromEntries(
      pins.map(({ name }, i) => [
        name,
        parseInt(
          patterns[i].replaceAll("?", () => String((row >> --remaining) & 1)),
          2,
        ),
      ]),
    );
    return { inputs, expected: {} };
  });
}

export function VectorCheck({
  doc,
  circuit,
  onClose,
}: {
  doc: Document;
  circuit: Circuit;
  onClose: () => void;
}) {
  const [target] = useState({
    id: doc.id,
    revision: doc.revision,
    circuit: circuit.name,
  });
  const [showVectors, allowVectors] = useState(
    () =>
      !circuit.components.some(
        (c) =>
          c.library !== null &&
          (["Clock", "Counter", "Register", "RAM", "Shift Register"].includes(
            c.name,
          ) ||
            c.name.endsWith(" Flip-Flop")),
      ),
  );
  const [showTrace, allowTrace] = useState(!showVectors);
  const [pins, setPins] = useState<Pins>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void pinsOf(target, circuit)
      .then((next) => {
        if (active) setPins(next);
      })
      .catch((e) => {
        if (active) setError(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [target, circuit]);
  return (
    <DialogFrame
      title={`批量试输入 · ${target.circuit}`}
      aria-label="批量试输入"
      onClose={onClose}
      maxWidth="760px"
    >
      <DialogBody className="vector-check">
        {error ? (
          <p role="alert" className="dialog-error">
            {error}
          </p>
        ) : pins ? (
          <Tabs.Root
            defaultValue={showVectors ? "vectors" : "trace"}
            onValueChange={(tab) => {
              if (tab === "vectors") allowVectors(true);
              else allowTrace(true);
            }}
          >
            <Tabs.List aria-label="输入方式">
              <Tabs.Trigger value="vectors">独立输入</Tabs.Trigger>
              <Tabs.Trigger value="trace">连续时序</Tabs.Trigger>
            </Tabs.List>
            <Tabs.Content className="vector-pane" value="vectors" forceMount>
              {showVectors && <Sweep target={target} {...pins} />}
            </Tabs.Content>
            <Tabs.Content className="vector-pane" value="trace" forceMount>
              {showTrace && <TraceCheck target={target} {...pins} />}
            </Tabs.Content>
          </Tabs.Root>
        ) : (
          <span role="status">正在读取引脚…</span>
        )}
      </DialogBody>
    </DialogFrame>
  );
}

function Sweep({ inputs, outputs, target }: Pins & { target: Target }) {
  const whole = inputs.reduce((sum, p) => sum + p.width, 0) <= 10;
  const [patterns, edit] = useState(() =>
    inputs.map((p) => (whole ? "?" : "0").repeat(p.width)),
  );
  const [settings, configure] = useState(!whole);
  const [engine, select] = useState<CheckEngine>("auto");
  const [submitted, submit] = useState(patterns);
  const [result, show] = useState<Check>();
  const [error, fail] = useState("");
  const [page, turn] = useState(0);
  const [hideEmpty, setHideEmpty] = useState(false);
  const varying = varyingBits(inputs, patterns);
  useEffect(() => {
    let active = true;
    const count = varyingBits(inputs, submitted);
    if (typeof count === "string") return;
    const vectors = combinations(inputs, submitted, count);
    show(undefined);
    fail("");
    void command<Check>({ op: "simulate", ...target, vectors, engine })
      .then((data) => {
        if (active) show(data);
      })
      .catch((e) => {
        if (active) fail(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [inputs, submitted, engine, target]);

  const limit = 24;
  const first = page * limit;
  const count = result?.rows.length ?? 0;
  const driven = result
    ? outputs.filter(({ name }) =>
        result.rows.some(
          (row) => row.oscillating || /[01E]/.test(row.outputs[name].bits),
        ),
      )
    : outputs;
  const canHide = driven.length > 0 && driven.length < outputs.length;
  const columns = canHide && hideEmpty ? driven : outputs;
  return (
    <>
      <div className="vector-line">
        <span className="muted">每行从初始状态开始，不影响当前仿真。</span>
        <CheckEngineChoice
          value={engine}
          onChange={select}
          disabled={patterns !== submitted}
        />
      </div>
      {!!inputs.length && (
        <details
          open={settings}
          onToggle={(e) => configure(e.currentTarget.open)}
        >
          <summary>设置输入范围</summary>
          <p className="muted">每位填 0 或 1，填 ? 会分别尝试两个值。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (typeof varying !== "string") {
                const next = patterns.slice();
                edit(next);
                submit(next);
                turn(0);
                configure(false);
              }
            }}
          >
            <div className="vector-fields">
              {inputs.map(({ name, width }, i) => (
                <label key={name}>
                  <span>{name}</span>
                  <TextField.Root
                    aria-label={name}
                    spellCheck={false}
                    autoComplete="off"
                    value={patterns[i]}
                    maxLength={width}
                    onChange={(e) =>
                      edit(
                        patterns.map((s, k) => (i === k ? e.target.value : s)),
                      )
                    }
                  />
                </label>
              ))}
            </div>
            <div className="vector-line">
              {typeof varying === "string" ? (
                <span role="alert" className="dialog-error">
                  {varying}
                </span>
              ) : (
                <span>{2 ** varying} 组输入</span>
              )}
              <Button type="submit" disabled={typeof varying === "string"}>
                计算
              </Button>
            </div>
          </form>
        </details>
      )}
      {patterns !== submitted ? (
        <p className="muted">范围已修改，计算后查看结果。</p>
      ) : error ? (
        <p role="alert" className="dialog-error">
          {error}
        </p>
      ) : !result ? (
        <p role="status">正在计算…</p>
      ) : (
        <>
          <div className="vector-line">
            <span role="status">
              {result.engine === "rust"
                ? "Rust"
                : `原版 ${result.runtime.runtimeVersion}`}
              {result.fallbackReason && ` · ${result.fallbackReason}`}
            </span>
            {canHide && (
              <label className="vector-pages">
                <Checkbox checked={hideEmpty} onCheckedChange={setHideEmpty} />
                隐藏始终为 x 的输出
              </label>
            )}
            <div className="vector-pages">
              {count > limit && (
                <IconButton
                  aria-label="上一页"
                  disabled={!page}
                  onClick={() => turn(page - 1)}
                >
                  <ChevronLeft />
                </IconButton>
              )}
              {count > limit
                ? `${first + 1}–${Math.min(first + limit, count)} / ${count}`
                : `${count} 组输入`}
              {count > limit && (
                <IconButton
                  aria-label="下一页"
                  disabled={first + limit >= count}
                  onClick={() => turn(page + 1)}
                >
                  <ChevronRight />
                </IconButton>
              )}
            </div>
          </div>
          <div
            key={page}
            className="vector-rows"
            tabIndex={0}
            role="region"
            aria-label="输入和输出"
          >
            <table>
              <thead>
                <tr>
                  {!!inputs.length && (
                    <th scope="colgroup" colSpan={inputs.length}>
                      输入设定
                    </th>
                  )}
                  <th scope="colgroup" colSpan={columns.length}>
                    输出
                  </th>
                </tr>
                <tr>
                  {[...inputs, ...columns].map((p) => (
                    <th scope="col" key={p.name}>
                      {p.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(first, first + limit).map((row, i) => (
                  <tr key={i}>
                    {inputs.map(({ name, width }) => (
                      <td key={name}>
                        {row.inputs[name].toString(2).padStart(width, "0")}
                      </td>
                    ))}
                    {row.oscillating ? (
                      <td data-issue="error" colSpan={columns.length}>
                        振荡
                      </td>
                    ) : (
                      columns.map(({ name }) => {
                        const value = row.outputs[name].bits;
                        return (
                          <td
                            key={name}
                            data-issue={
                              value.includes("E")
                                ? "error"
                                : value.includes("x")
                                  ? "unknown"
                                  : undefined
                            }
                          >
                            {value}
                          </td>
                        );
                      })
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.rows.some((r) =>
            columns.some(({ name }) => /[xE]/.test(r.outputs[name].bits)),
          ) && <span className="muted">x 表示未定义，E 表示电气错误。</span>}
        </>
      )}
    </>
  );
}
