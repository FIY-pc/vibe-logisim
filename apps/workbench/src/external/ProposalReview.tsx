import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useSimulation } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Button } from "../design/ui";
import { LogicPicture } from "../editor/LogicPicture";
import type { LogicArea } from "../generated/LogicArea";
import type { Point } from "../generated/Point";
import { DialogBody, DialogFrame } from "../shared/Dialog";

interface Segment {
  from: Point;
  to: Point;
}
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
export interface Review {
  id: string;
  circuit: string;
  reason: string;
  autoSave: boolean;
  delta: {
    added: Segment[];
    removed: Segment[];
    attributes: {
      component: string;
      at: Point;
      part: string;
      name: string;
      from: string | null;
      to: string;
    }[];
  };
  pictures: {
    before: string;
    after: string;
    areas: LogicArea[];
    widthBefore: number;
    widthAfter: [number, number][];
  };
  checks?: { before: Checks; after: Checks } | null;
}

function point(p: Point) {
  return `(${p.x}, ${p.y})`;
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

function Comparison({ checks }: Pick<Review, "checks">) {
  if (!checks)
    return <p className="external-caution">未提供输入和预期，尚未核对功能。</p>;
  const { before, after } = checks;
  const total = after.passed + after.failed;
  const rows = after.rows.map((row) => ({
    row,
    old: before.rows.find((r) => r.index === row.index),
  }));
  return (
    <section className="external-checks">
      <h3>输入输出核对</h3>
      <p className={after.failed ? "external-caution" : "external-pass"}>
        通过 {before.passed}/{total} → {after.passed}/{total}
        {after.failed > 0 && `，仍有 ${after.failed} 组未通过`}
      </p>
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
            <tr key={row.index}>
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

export function ProposalReview({
  id,
  documentId,
  file,
  path,
  nested,
  client,
  review,
  current,
  view,
  onClose,
}: {
  id: string;
  documentId: string;
  file: string;
  path: string | null;
  nested: boolean;
  client: string;
  review: Review;
  current: boolean;
  view: () => unknown;
  onClose: () => void;
}) {
  const { stores } = useWorkbench();
  const running = useSimulation(
    (state) => state.run?.documentId === documentId,
  );
  const [after, setAfter] = useState(true);
  const [mark, setMark] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { pictures, delta, autoSave } = review;
  async function decide(apply: boolean) {
    if (!current || busy || (apply && running)) return;
    setBusy(true);
    setError("");
    const request = { id, token: review.id };
    try {
      if (apply) {
        const receipt = await stores.shell
          .getState()
          .busy(() =>
            invoke<{ saved: boolean; dirty: boolean; warning?: string | null }>(
              "external_apply",
              { ...request, view: view() },
            ),
          );
        const message = receipt.saved
          ? "已应用建议并写回工程文件"
          : receipt.dirty
            ? "已应用建议，尚未保存"
            : "已应用建议，内容与原文件一致";
        stores.notices
          .getState()
          .setNotice(
            receipt.warning
              ? message + "。" + receipt.warning
              : message + "，可撤销",
          );
      } else {
        await invoke("external_decline", request);
      }
      onClose();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogFrame
      className="external-review"
      title="审阅外部修改建议"
      maxWidth="1120px"
      closeDisabled={busy}
      closeLabel="稍后审阅"
      onClose={onClose}
      footer={
        <>
          <div className="external-disposition">
            {!current && !busy ? (
              <span role="alert">这份建议已失效，请重新提交。</span>
            ) : (
              <>
                {running ? (
                  <span role="status">
                    {nested
                      ? "停止仿真会退出当前实例，请在电路定义页重新提交建议。"
                      : "请先停止此文件的仿真。关闭预览会保留建议。"}
                  </span>
                ) : autoSave ? (
                  "应用后将自动写回工程文件，撤销也会写回。"
                ) : (
                  "应用后仍需手动保存，可一步撤销。"
                )}
                {error && <div role="alert">{error}</div>}
              </>
            )}
          </div>
          <Button
            variant="outline"
            color="gray"
            disabled={busy || !current}
            onClick={() => void decide(false)}
          >
            拒绝建议
          </Button>
          <Button
            disabled={busy || running || !current}
            onClick={() => void decide(true)}
          >
            {autoSave ? "应用并写回" : "应用到草稿"}
          </Button>
        </>
      }
    >
      <DialogBody className="external-review-body">
        <div className="external-diagram">
          <div className="external-compare">
            <Button
              variant={after ? "ghost" : "soft"}
              aria-pressed={!after}
              onClick={() => setAfter(false)}
            >
              改前
            </Button>
            <Button
              variant={after ? "soft" : "ghost"}
              aria-pressed={after}
              onClick={() => setAfter(true)}
            >
              改后
            </Button>
            <span>静态图</span>
            <Button
              variant="ghost"
              color="gray"
              aria-pressed={mark}
              onClick={() => setMark(!mark)}
            >
              {mark ? "隐藏标记" : "显示标记"}
            </Button>
          </div>
          <LogicPicture
            image={after ? pictures.after : pictures.before}
            alt={after ? "建议应用后的静态电路图" : "修改前的静态电路图"}
            focusLabel="定位改动"
            areas={mark ? pictures.areas : []}
          />
        </div>
        <aside>
          <h3>
            <bdi>{file}</bdi> · <bdi>{review.circuit}</bdi>
          </h3>
          <p>{path ? <bdi dir="ltr">{path}</bdi> : "尚未保存的电路"}</p>
          <p>修改电路定义会影响它的所有实例。</p>
          <p>
            <bdi>{client}</bdi> 的说明
          </p>
          <blockquote>
            <bdi>{review.reason}</bdi>
          </blockquote>
          <h3>实际改动</h3>
          <ul>
            {delta.removed.map((line, i) => (
              <li key={"r" + i}>
                删除导线 {point(line.from)} → {point(line.to)}
              </li>
            ))}
            {delta.added.map((line, i) => (
              <li key={"a" + i}>
                添加导线 {point(line.from)} → {point(line.to)}
              </li>
            ))}
            {delta.attributes.map((a, i) => (
              <li key={"v" + i}>
                <bdi>{a.part}</bdi> {point(a.at)} · <bdi>{a.name}</bdi>{" "}
                <bdi>{a.from ?? "默认值"}</bdi> → <bdi>{a.to || "空"}</bdi>
              </li>
            ))}
          </ul>
          {(pictures.widthBefore > 0 || pictures.widthAfter.length > 0) && (
            <p
              className={
                pictures.widthAfter.length
                  ? "external-caution"
                  : "external-pass"
              }
            >
              位宽冲突点 {pictures.widthBefore} → {pictures.widthAfter.length}
            </p>
          )}
          <Comparison checks={review.checks} />
        </aside>
      </DialogBody>
    </DialogFrame>
  );
}
