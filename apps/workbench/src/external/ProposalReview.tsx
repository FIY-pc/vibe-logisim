import type { sharedUse } from "./location";
import { useRef, useState } from "react";
import {
  ReviewChecks,
  reviewWarnings,
  reviewedCases,
  type CheckResults,
} from "./ReviewChecks";
import { caseFile, type LoadedCases } from "../simulation/caseFile";
import { invoke } from "@tauri-apps/api/core";
import { useSimulation } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { Button } from "../design/ui";
import { LogicPicture } from "../editor/LogicPicture";
import type { LogicArea, Point } from "../../../../sdk/typescript/index.ts";
import { DialogBody, DialogFrame } from "../shared/Dialog";

function edgeName(value: string | null) {
  if (value === "rising") return "上升沿";
  if (value === "falling") return "下降沿";
  if (value === "high") return "高电平";
  if (value === "low") return "低电平";
  return value ?? "默认值";
}

interface Segment {
  from: Point;
  to: Point;
}
export interface Review extends CheckResults {
  id: string;
  circuit: string;
  reason: string;
  autoSave: boolean;
  hadUnsavedChanges: boolean;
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
    beforeAreas: LogicArea[];
    areas: LogicArea[];
    widthBefore: number;
    widthAfter: [number, number][];
  };
}

function point(p: Point) {
  return `(${p.x}, ${p.y})`;
}

export function ProposalReview({
  id,
  documentId,
  file,
  path,
  client,
  review,
  shared,
  rememberCases,
  current,
  view,
  onClose,
}: {
  id: string;
  documentId: string;
  file: string;
  path: string | null;
  client: string;
  review: Review;
  shared: ReturnType<typeof sharedUse>;
  rememberCases?: (value: LoadedCases) => void;
  current: boolean;
  view: () => unknown;
  onClose: () => void;
}) {
  const { stores } = useWorkbench();
  const runId = useSimulation((state) =>
    state.run?.documentId === documentId ? state.run.runId : null,
  );
  const [after, setAfter] = useState(true);
  const [mark, setMark] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { pictures, delta, autoSave } = review;
  const checks = useRef<HTMLDivElement>(null);
  const warning = reviewWarnings(review);
  const savesDraft = autoSave && review.hadUnsavedChanges;
  async function decide(apply: boolean) {
    if (!current || busy) return;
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
              { ...request, view: view(), runId },
            ),
          );
        const cases = reviewedCases(review);
        if (cases) {
          rememberCases?.({
            id: documentId,
            circuit: review.circuit,
            name: "已应用的建议",
            input: caseFile(review.circuit, cases),
          });
        }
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
                {runId && (
                  <div role="status">
                    应用后仿真将更新，时序和波形可能重置。
                  </div>
                )}
                {savesDraft ? (
                  <span role="alert">
                    这份文件还有未保存的改动，应用时会一同写回。撤销建议后，原有改动仍保存在磁盘上。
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
          <Button disabled={busy || !current} onClick={() => void decide(true)}>
            {savesDraft
              ? "应用并保存整份文件"
              : autoSave
                ? "应用并写回"
                : "应用到草稿"}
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
            areas={mark ? (after ? pictures.areas : pictures.beforeAreas) : []}
          />
        </div>
        <aside>
          <h3>
            <bdi>{file}</bdi> · <bdi>{review.circuit}</bdi>
          </h3>
          <p>{path ? <bdi dir="ltr">{path}</bdi> : "尚未保存的电路"}</p>
          {warning && (
            <div className="external-review-notice" role="status">
              <span>{warning}</span>
              <Button
                variant="ghost"
                onClick={() => {
                  checks.current?.focus({ preventScroll: true });
                  checks.current?.scrollIntoView({ block: "start" });
                }}
              >
                查看核对
              </Button>
            </div>
          )}
          {shared && (
            <p className="external-caution">
              {shared.parent ? (
                <>
                  「<bdi>{shared.parent}</bdi>」中
                </>
              ) : (
                <>{shared.sheets} 张电路中</>
              )}
              的 {shared.count} 处「<bdi>{shared.child}</bdi>」都会改变。
            </p>
          )}
          <p>
            <bdi>{client}</bdi> 建议
          </p>
          <blockquote>
            <bdi>{review.reason}</bdi>
          </blockquote>
          {delta.attributes.length > 0 && (
            <ul>
              {delta.attributes.map((a, i) => (
                <li key={"v" + i}>
                  {a.name === "trigger" && a.part === "Register" ? (
                    <>
                      寄存器 {point(a.at)} · 触发方式{" "}
                      <bdi>{edgeName(a.from)}</bdi> →{" "}
                      <bdi>{edgeName(a.to)}</bdi>
                    </>
                  ) : (
                    <>
                      <bdi>{a.part}</bdi> {point(a.at)} · <bdi>{a.name}</bdi>{" "}
                      <bdi>{a.from ?? "默认值"}</bdi> →{" "}
                      <bdi>{a.to || "空"}</bdi>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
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
          <div ref={checks} tabIndex={-1}>
            <ReviewChecks
              circuit={review.circuit}
              checks={review.checks}
              timing={review.timing}
            />
          </div>
          {(delta.removed.length > 0 || delta.added.length > 0) && (
            <details
              className="external-wire-list"
              open={!review.checks && !review.timing}
            >
              <summary>
                导线改动　添加 {delta.added.length} 段，删除{" "}
                {delta.removed.length} 段
              </summary>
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
              </ul>
            </details>
          )}
        </aside>
      </DialogBody>
    </DialogFrame>
  );
}
