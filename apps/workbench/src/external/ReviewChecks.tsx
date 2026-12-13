import type { Point } from "../generated/Point";

interface Row {
  index: number;
  inputs: Record<string, number>;
  expected: Record<string, number>;
  outputs: Record<string, { bits: string; value: number | null }>;
  status: "failed" | "passed";
  oscillating: boolean;
}
interface Checks {
  passed: number;
  failed: number;
  rows: Row[];
}

function values(row: Record<string, number>) {
  return (
    Object.entries(row)
      .map(([k, v]) => k + "=" + v)
      .join("，") || "无"
  );
}

function output(row: Row) {
  if (row.oscillating) return "振荡";
  return Object.keys(row.expected)
    .map((key) => {
      const out = row.outputs[key];
      return key + "=" + (out?.value ?? out?.bits ?? "？");
    })
    .join("，");
}

function Comparison({
  checks,
}: {
  checks: NonNullable<CheckResults["checks"]>;
}) {
  const { before, after } = checks;
  const total = after.passed + after.failed;
  const rows = after.rows.map((row) => ({
    row,
    old: before.rows.find((r) => r.index === row.index),
  }));
  const regressions = rows.filter(
    ({ row, old }) => old?.status === "passed" && row.status !== "passed",
  ).length;
  return (
    <section className="external-checks">
      <h3>输入输出核对</h3>
      <p className={after.failed ? "external-caution" : "external-pass"}>
        通过 {before.passed}/{total} → {after.passed}/{total}
        {after.failed > 0 && `，${after.failed} 组未通过`}
      </p>
      {regressions > 0 && (
        <p className="external-regression">
          原本通过的 {regressions} 组输入现在未通过。
        </p>
      )}
      <table>
        <thead>
          <tr>
            <th>输入</th>
            <th>预期</th>
            <th>改前</th>
            <th>改后</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ row, old }) => (
            <tr
              key={row.index}
              data-regression={
                old?.status === "passed" && row.status !== "passed"
              }
            >
              <td>
                <bdi>{values(row.inputs)}</bdi>
              </td>
              <td>
                <bdi>{values(row.expected)}</bdi>
              </td>
              <td data-result={old?.status}>
                <bdi>{old ? output(old) : "？"}</bdi>
              </td>
              <td data-result={row.status}>
                <bdi>{output(row)}</bdi>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>预期由外部助手提供。每行独立仿真，仅核对表中所列输出。</p>
    </section>
  );
}

interface Observation {
  component: string;
  port: number;
  tick: number;
  status: "passed" | "failed" | "unreached";
  expected: number;
  value: number | null;
  bits: string | null;
}

interface Trace {
  checks: Observation[];
  passed: number;
  requestedTicks: number;
  completed: boolean;
  oscillating: boolean;
  throughTick: number;
}

interface Timing {
  inputs: Record<string, number>;
  events: { tick: number; input: string; value: number }[];
  ports: { component: string; port: number; part: string; at: Point }[];
  before: Trace;
  after: Trace;
}

export interface CheckResults {
  checks?: { before: Checks; after: Checks } | null;
  timing?: Timing | null;
}

function sample(trace: Trace, check: Observation) {
  if (check.status === "unreached") return "未采到";
  if (trace.oscillating && trace.throughTick === check.tick) return "振荡";
  return check.value ?? check.bits ?? "未知";
}

function TimingComparison({ timing }: { timing: Timing }) {
  const { before, after, inputs, events, ports } = timing;
  const count = after.checks.length;
  const passed = after.completed && after.passed === count;
  const regressions = after.checks.filter(
    (row, index) =>
      before.checks[index].status === "passed" && row.status !== "passed",
  ).length;
  return (
    <section className="external-checks">
      <h3>时序核对</h3>
      <p className={passed ? "external-pass" : "external-caution"}>
        通过 {before.passed}/{count} → {after.passed}/{count}
        {!before.completed && `，改前运行在第 ${before.throughTick} 步中断`}
        {!after.completed && `，改后运行在第 ${after.throughTick} 步中断`}
      </p>
      {regressions > 0 && (
        <p className="external-regression">
          原本通过的 {regressions} 个时序检查现在未通过。
        </p>
      )}
      <p>
        初始输入 <bdi>{values(inputs)}</bdi> · 共 {after.requestedTicks} 步
      </p>
      {events.length > 0 && (
        <ol>
          {events.map((event, i) => (
            <li key={i}>
              第 {event.tick} 步将 <bdi>{event.input}</bdi> 设为 {event.value}
            </li>
          ))}
        </ol>
      )}
      {ports.map(({ component, port, part, at }) => (
        <table key={component + ":" + port}>
          <caption>
            <bdi>{part}</bdi> ({at.x}, {at.y}) · 端口 {port}
          </caption>
          <thead>
            <tr>
              <th>步数</th>
              <th>预期</th>
              <th>改前</th>
              <th>改后</th>
            </tr>
          </thead>
          <tbody>
            {after.checks.map((row, i) => {
              if (row.component !== component || row.port !== port) return null;
              // The host compares the same ordered assertions, including
              // any steps that could not be reached in one of the runs.
              const old = before.checks[i];
              return (
                <tr
                  key={row.tick}
                  data-regression={
                    old.status === "passed" && row.status !== "passed"
                  }
                >
                  <td>{row.tick}</td>
                  <td>{row.expected}</td>
                  <td data-result={old.status}>{sample(before, old)}</td>
                  <td data-result={row.status}>{sample(after, row)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
      <p>
        预期由外部助手提供。两次核对都从初始状态开始。第 0
        步不推进时钟，之后每步先推进时钟，再按顺序改变输入并采样。
      </p>
    </section>
  );
}

export function ReviewChecks({ checks, timing }: CheckResults) {
  if (!checks && !timing) {
    return <p className="external-caution">未提供输入和预期，尚未核对功能。</p>;
  }
  return (
    <>
      {timing && <TimingComparison timing={timing} />}
      {checks && <Comparison checks={checks} />}
    </>
  );
}
