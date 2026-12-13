import { useEffect, useState } from "react";
import { Tabs } from "@radix-ui/themes";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button, IconButton, TextField } from "../design/ui";
import { LogicPicture } from "../editor/LogicPicture";
import { suggestedPinNames } from "../editor/logicPinNames";
import type { ConnectionFocus } from "../editor/connectivity";
import type { CheckEngine } from "../generated/CheckEngine";
import type { Circuit, Document } from "../shared/types";
import { Checkbox } from "../shared/Checkbox";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import { command } from "../shared/transport";
import { CheckEngineChoice } from "./CheckEngineChoice";
import { TraceCheck } from "./TraceCheck";
import "./VectorCheck.css";

export type Target = {
  id: string;
  revision: string;
  circuit: string;
  pin_names?: Record<string, string>;
};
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

async function pinsOf({ pin_names, ...target }: Target, circuit: Circuit) {
  const components = circuit.components
    .filter((c) => c.library !== null && c.name === "Pin")
    .map((c) => c.id);
  const inputs: Pin[] = [],
    outputs: Pin[] = [];
  if (!components.length) return { inputs, outputs };
  const { focus } = await command<{ focus: ConnectionFocus }>({
    op: "connections",
    ...target,
    components,
    wires: [],
  });
  const pins = focus.components.filter((c) => !c.partial);
  if (pins.length !== components.length)
    throw new Error("引脚已改变，请重新打开。");
  const names = new Set<string>();
  for (const pin of pins) {
    const name = pin_names?.[pin.componentId] ?? pin.selector?.label;
    if (!name?.trim())
      throw new Error("无法识别引脚，请选中引脚，在属性中设置标签。");
    if (names.has(name))
      throw new Error(
        `多个引脚都叫「${name}」。请选中其中一个，在属性中修改标签。`,
      );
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
  if (outputs.length && inputs.length > 256)
    throw new Error("批量仿真最多支持 256 个输入引脚。");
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
  onPlaceInput,
  onPlaceOutput,
  onClose,
}: {
  doc: Document;
  circuit: Circuit;
  onPlaceInput?: () => void;
  onPlaceOutput?: () => void;
  onClose: () => void;
}) {
  const [target] = useState(() => ({
    id: doc.id,
    revision: doc.revision,
    circuit: circuit.name,
    pin_names: suggestedPinNames(doc, circuit),
  }));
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
  if (pins && !pins.outputs.length) {
    const start = !pins.inputs.length && onPlaceInput;
    return (
      <DialogFrame
        title="批量试输入"
        onClose={onClose}
        dismissOnOutside
        maxWidth="460px"
        footer={
          (start || onPlaceOutput) && (
            <>
              {onPlaceOutput && (
                <Button
                  color={start ? "gray" : undefined}
                  variant={start ? "soft" : "solid"}
                  onClick={onPlaceOutput}
                >
                  放置输出引脚
                </Button>
              )}
              {start && <Button onClick={start}>放置输入引脚</Button>}
            </>
          )
        }
      >
        <DialogBody>
          <div role="status">
            {pins.inputs.length
              ? "还缺一个输出引脚。把它接到你想观察的信号上。"
              : "先在电路中接好输入和输出引脚，就能查看不同输入下的结果。"}
          </div>
        </DialogBody>
      </DialogFrame>
    );
  }
  return (
    <DialogFrame
      title={`批量试输入 · ${target.circuit}`}
      aria-label="批量试输入"
      onClose={onClose}
      maxWidth="760px"
      dismissOnOutside={!!error}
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
              {target.pin_names && (
                <Tabs.Trigger value="pin-map">引脚对照</Tabs.Trigger>
              )}
            </Tabs.List>
            {target.pin_names && (
              <Tabs.Content
                className="vector-pane vector-pin-map"
                value="pin-map"
              >
                <PinMap target={target} />
              </Tabs.Content>
            )}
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

function PinMap({ target }: { target: Target }) {
  const [image, show] = useState("");
  const [problem, fail] = useState("");
  useEffect(() => {
    let active = true;
    void command<{ image: string }>({ op: "render", ...target }).then(
      (result) => {
        if (active) show(result.image);
      },
      (e) => {
        if (active) fail(String(e.message ?? e));
      },
    );
    return () => {
      active = false;
    };
  }, [target]);
  if (problem)
    return (
      <p role="alert" className="dialog-error">
        {problem}
      </p>
    );
  if (!image) return <span role="status">正在读取引脚…</span>;
  return (
    <>
      <span>未命名引脚只在本次试算中使用图上的名称。</span>
      <LogicPicture image={image} alt="带临时引脚名的电路" />
    </>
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
        if (!active) return;
        const missing = outputs.find(({ name }) =>
          data.rows.some((row) => !row.oscillating && !row.outputs[name]?.bits),
        );
        if (missing)
          fail(`未读到输出「${missing.name}」，请检查引脚及其标签。`);
        else show(data);
      })
      .catch((e) => {
        if (active) fail(String(e.message ?? e));
      });
    return () => {
      active = false;
    };
  }, [inputs, outputs, submitted, engine, target]);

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
        <span className="muted">
          {target.pin_names
            ? "未命名引脚使用临时名称，见「引脚对照」。"
            : "每行从初始状态开始，不影响当前仿真。"}
        </span>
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
          {result.rows.some(
            (r) =>
              !r.oscillating &&
              columns.some(({ name }) => /[xE]/.test(r.outputs[name].bits)),
          ) && (
            <span className="muted">
              {driven.length === 0
                ? "所有输出均为 x（未定义）。请检查输出引脚是否已接线。"
                : "x 表示未定义，E 表示电气错误。"}
            </span>
          )}
        </>
      )}
    </>
  );
}
