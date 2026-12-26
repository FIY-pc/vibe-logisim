import type {
  CaseResult as Result,
  Reading,
  Values,
  Vector,
} from "../../../../sdk/typescript/index.ts";
import { useRef, useState, useEffect } from "react";
import { Download, FileUp, RotateCw } from "lucide-react";
import { Button } from "../design/ui";
import type { Circuit } from "../shared/types";
import { Checkbox } from "../shared/Checkbox";
import { workbench } from "../shared/transport";
import type { Target } from "./VectorCheck";

import {
  caseFile,
  exportCases,
  readCaseFile,
  type LoadedCases,
} from "./caseFile";

function values(items: Values) {
  return Object.entries(items)
    .map(([pin, value]) => pin + "=" + value)
    .join("，");
}

function value(data?: Reading) {
  return data?.value ?? data?.bits ?? "未采到";
}

interface Props {
  target: Target;
  circuit: Circuit;
  circuits: Circuit[];
  runOnOpen?: boolean;
  last?: LoadedCases;
  remember?: (cases: LoadedCases) => void;
  locate?: (id: string, sheet: string) => void;
}

// The first failure is a shareable requirement. Never include another
// student's observations, a source path or an instruction from the client.
function counterexample(result: Result) {
  if (result.kind === "vectors") {
    const row = result.rows.find(
      (r) => r.status === "failed" && !r.oscillating,
    );
    return (
      row &&
      caseFile(result.circuit, [{ inputs: row.inputs, expected: row.expected }])
    );
  }
  const row = result.checks.find(
    (r) =>
      r.status === "failed" &&
      !(result.oscillating && r.tick === result.throughTick),
  );
  if (!row) return;
  return caseFile(result.circuit, {
    inputs: result.plan.inputs,
    events: result.plan.events.filter((e) => e.tick <= row.tick),
    ticks: Math.max(row.tick, 1),
    watches: [
      {
        ...(row.pin
          ? { pin: row.pin }
          : row.driver
            ? { driver: row.driver }
            : { component: row.component, port: row.port }),
        expected: [{ tick: row.tick, value: row.expected }],
      },
    ],
  });
}

function Report({
  result,
  circuit,
  locate,
}: Pick<Props, "circuit" | "locate"> & { result: Result }) {
  const [copyLabel, labelCopy] = useState("复制首个反例");
  const example = counterexample(result);
  const timing = result.kind === "timing";
  const total = timing ? result.checks.length : result.rows.length;
  const [failures, filter] = useState(total > 64 && result.passed < total);
  const complete = !timing || result.completed;
  const ends = new Map(circuit.components.map((c) => [c.id, c]));
  const pins = new Map<string, string | undefined>();
  for (const part of circuit.components) {
    if (part.name !== "Pin" || part.library === null) continue;
    const name = part.attributes.label;
    if (name) pins.set(name, pins.has(name) ? undefined : part.id);
  }
  function signal(id: string | undefined, name: string) {
    return id && locate ? (
      <button
        type="button"
        className="case-signal"
        title="在电路中定位"
        onClick={() => locate(id, circuit.name)}
      >
        <bdi>{name}</bdi>
      </button>
    ) : (
      <bdi>{name}</bdi>
    );
  }
  return (
    <>
      <div className="vector-line">
        <div
          className="case-summary"
          data-passed={complete && total > 0 && result.passed === total}
          role="status"
        >
          通过 {result.passed}/{total} {timing ? "项" : "组"}
          {timing && !result.completed && (
            <> · 在第 {result.throughTick} 步中断</>
          )}
        </div>
        {example && (
          <Button
            variant="ghost"
            color="gray"
            onBlur={() => labelCopy("复制首个反例")}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(example);
                labelCopy("已复制");
              } catch {
                labelCopy("复制失败，重试");
              }
            }}
          >
            {copyLabel}
          </Button>
        )}
        {result.passed < total && (
          <label className="case-filter">
            <Checkbox checked={failures} onCheckedChange={filter} />
            只看未通过
          </label>
        )}
      </div>
      {timing &&
        (Object.keys(result.plan.inputs).length > 0 ||
          result.plan.events.length > 0) && (
          <details>
            <summary>输入变化</summary>
            <ol className="case-events">
              {Object.keys(result.plan.inputs).length > 0 && (
                <li>
                  初始输入　<bdi>{values(result.plan.inputs)}</bdi>
                </li>
              )}
              {result.plan.events
                .slice()
                .sort((a, b) => a.tick - b.tick)
                .map((e, index) => (
                  <li key={index}>
                    第 {e.tick} 步　
                    {"values" in e ? (
                      <>
                        同时设置 <bdi>{values(e.values)}</bdi>
                      </>
                    ) : (
                      <bdi>
                        {e.input}={e.value}
                      </bdi>
                    )}
                  </li>
                ))}
            </ol>
          </details>
        )}
      <div className="vector-rows case-rows">
        <table>
          <thead>
            <tr>
              <th>{timing ? "步数" : "输入"}</th>
              <th>信号</th>
              <th>预期</th>
              <th>实测</th>
              <th>结果</th>
            </tr>
          </thead>
          <tbody>
            {timing
              ? result.checks.map((row, i) => {
                  if (failures && row.status === "passed") return null;
                  const part = ends.get(row.component);
                  const title =
                    part?.attributes.label?.trim() ||
                    part?.name ||
                    row.component;
                  const label =
                    part?.name === "Pin" &&
                    part.library !== null &&
                    part?.attributes.label?.trim()
                      ? title
                      : title +
                        " (" +
                        (part?.location.x ?? "?") +
                        ", " +
                        (part?.location.y ?? "?") +
                        ") · " +
                        row.port;
                  return (
                    <tr key={i} data-state={row.status}>
                      <td>{row.tick}</td>
                      <td>
                        {signal(
                          part?.id,
                          row.driver
                            ? row.driver + " 的驱动端 · " + label
                            : label,
                        )}
                      </td>
                      <td>{row.expected}</td>
                      <td>
                        {row.status === "unreached"
                          ? "未采到"
                          : result.oscillating &&
                              result.throughTick === row.tick
                            ? "振荡"
                            : value(row)}
                      </td>
                      <td>
                        {row.status === "passed"
                          ? "通过"
                          : row.status === "unreached"
                            ? "未核对"
                            : "未通过"}
                      </td>
                    </tr>
                  );
                })
              : result.rows.flatMap((row, i) =>
                  Object.entries(row.expected).map(([name, expected]) => {
                    const reading = row.outputs[name];
                    const passed =
                      !row.oscillating && reading?.value === expected;
                    if (failures && passed) return null;
                    return (
                      <tr
                        key={i + ":" + name}
                        data-state={passed ? "passed" : "failed"}
                      >
                        <td>
                          <bdi>{values(row.inputs) || "无"}</bdi>
                        </td>
                        <td>{signal(pins.get(name), name)}</td>
                        <td>{expected}</td>
                        <td>{row.oscillating ? "振荡" : value(reading)}</td>
                        <td>{passed ? "通过" : "未通过"}</td>
                      </tr>
                    );
                  }),
                )}
          </tbody>
        </table>
      </div>
    </>
  );
}

/** Only the data is remembered. Every result comes from a fresh check against the open revision. */
export function CaseCheck({
  target,
  circuit,
  circuits,
  last,
  runOnOpen,
  remember,
  locate,
}: Props) {
  const [source, choose] = useState(last);
  const [typed, type] = useState("");
  const [result, show] = useState<Result>();
  const [message, error] = useState("");
  const [busy, running] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const display = circuits.find((part) => part.name === result?.circuit);
  const [saving, save] = useState(false);
  const [initial] = useState(runOnOpen ? last : undefined);
  // This dialog is mounted by a deliberate click on the offered check.
  // Receiving a message alone must never start a simulation.
  useEffect(() => {
    if (!initial) return;
    let active = true;
    queueMicrotask(() => {
      if (active) void check(initial.name, initial.input, initial.circuit);
    });
    return () => {
      active = false;
    };
  }, [initial]);
  const token = useRef(0);
  useEffect(
    () => () => {
      token.current++;
    },
    [],
  );
  async function check(
    name: string,
    data: File | string,
    fallback = circuit.name,
  ) {
    const id = ++token.current;
    error("");
    show(undefined);
    running(true);
    try {
      if (typeof data !== "string" && data.size > 512 * 1024)
        throw new Error("用例超过 512 KB，请分批核对。");
      const input = typeof data === "string" ? data : await data.text();
      if (id !== token.current) return;
      if (new TextEncoder().encode(input).length > 512 * 1024)
        throw new Error("用例超过 512 KB，请分批核对。");
      const file = readCaseFile(input, fallback);
      if (!circuits.some((c) => c.name === file.circuit))
        throw new Error("当前文件没有用例指定的电路「" + file.circuit + "」。");
      const cases = { id: target.id, circuit: file.circuit, input, name };
      const reply = await workbench.circuit(target, file.circuit).check(input);
      if (id !== token.current) return;
      if (
        reply.document !== target.id ||
        reply.revision !== target.revision ||
        reply.circuit !== file.circuit
      )
        throw new Error("电路已改变，请重新核对。");
      // The host validates names and values and returns vectors in request
      // order. Display the author's column order rather than a sorted map.
      if (reply.kind === "vectors") {
        const original: Pick<Vector, "inputs" | "expected">[] = file.cases;
        for (const [index, row] of reply.rows.entries()) {
          row.inputs = original[index].inputs;
          row.expected = original[index].expected;
        }
      }
      choose(cases);
      type("");
      remember?.(cases);
      show(reply);
    } catch (e) {
      if (id === token.current) error(String((e as Error).message ?? e));
    } finally {
      if (id === token.current) running(false);
    }
  }
  return (
    <>
      <div className="vector-line case-line">
        <input
          ref={picker}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void check(file.name, file);
          }}
        />
        <Button
          variant="outline"
          color="gray"
          disabled={busy}
          onClick={() => picker.current?.click()}
        >
          <FileUp size={15} />
          打开用例…
        </Button>
        <input
          className="case-paste"
          type="text"
          aria-label="粘贴用例"
          placeholder="或在这里粘贴用例"
          value={typed}
          onChange={(e) => {
            type(e.currentTarget.value);
            error("");
            show(undefined);
          }}
          onKeyDown={(e) => {
            if (
              e.key === "Enter" &&
              !e.nativeEvent.isComposing &&
              typed.trim()
            ) {
              e.preventDefault();
              void check("输入的用例", typed);
            }
          }}
          disabled={busy}
          onPaste={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const text = e.clipboardData.getData("text/plain");
            type(text.length > 512 * 1024 ? "" : text);
            void check("粘贴的用例", text);
          }}
        />
        {typed.trim() && !busy && (
          <Button onClick={() => void check("输入的用例", typed)}>核对</Button>
        )}
      </div>
      {source && !typed && (
        <div className="vector-line">
          <bdi className="case-filename">
            {source.circuit} · {source.name}
          </bdi>
          <Button
            variant="ghost"
            color="gray"
            disabled={busy || saving}
            onClick={async () => {
              save(true);
              error("");
              try {
                await exportCases(source);
              } catch (e) {
                error(String((e as Error).message ?? e));
              } finally {
                save(false);
              }
            }}
          >
            <Download size={14} />
            导出用例…
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              void check(source.name, source.input, source.circuit)
            }
          >
            <RotateCw size={14} />
            {busy ? "正在核对…" : "重新核对"}
          </Button>
        </div>
      )}
      {message && (
        <div className="dialog-error" role="alert">
          {message}
        </div>
      )}
      {result && display && (
        <Report result={result} circuit={display} locate={locate} />
      )}
    </>
  );
}
