import { useId, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "../design/ui";
import { DialogBody, DialogFooter, DialogFrame } from "../shared/Dialog";
import type { Document } from "../shared/types";
import {
  previewProjectExport,
  type ExportPlan,
  type ExportTarget,
} from "./projectExport";

export function ProjectExportDialog({
  doc,
  initialPlan,
  onClose,
  onExport,
}: {
  doc: Document;
  initialPlan: ExportPlan;
  onClose: () => void;
  onExport: (plan: ExportPlan, target: ExportTarget) => Promise<boolean>;
}) {
  const group = useId();
  const [plan, setPlan] = useState(initialPlan);
  // If the original version is blocked, the sender must explicitly choose Vibe.
  const [target, setTarget] = useState<ExportTarget | null>(
    !plan.logisim
      ? "vibe"
      : plan.logisim.status === "available"
        ? "logisim"
        : null,
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const original = plan.logisim;
  const blocked = original?.status === "unavailable";
  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (error) {
        const next = await previewProjectExport(doc);
        if (plan.logisim && !next.logisim)
          throw new Error("工程内容已改变，请关闭窗口后重新导出。");
        setPlan(next);
        if (target === "logisim" && next.logisim?.status !== "available")
          setTarget(null);
        setError("");
      } else if (target && (await onExport(plan, target))) {
        onClose();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const option = (
    value: ExportTarget,
    title: string,
    hint: string,
    disabled = false,
  ) => (
    <label className="project-export-option" data-blocked={disabled}>
      <input
        type="radio"
        name={group}
        value={value}
        aria-label={title}
        aria-describedby={group + value}
        disabled={busy || disabled}
        checked={target === value}
        onChange={() => setTarget(value)}
      />
      <span>
        <span className="project-export-label">{title}</span>
        <span className="project-export-hint" id={group + value}>
          {hint}
        </span>
      </span>
    </label>
  );
  return (
    <DialogFrame
      title="导出工程"
      aria-label="导出工程"
      maxWidth="440px"
      className="project-export"
      closeDisabled={busy}
      onClose={onClose}
    >
      <DialogBody
        data-autofocus
        tabIndex={-1}
        onKeyDown={(event) => {
          if (
            event.key === "Enter" &&
            !event.repeat &&
            !event.nativeEvent.isComposing
          )
            void submit();
        }}
      >
        {original && (
          <div role="radiogroup" aria-label="打开方式">
            {option(
              "logisim",
              "原版 Logisim（2.16）",
              blocked
                ? original.reason + "。"
                : [
                    original.adjustedRefresh && target === "logisim"
                      ? "自定义面板在原版中会实时刷新，不影响原工程。"
                      : "",
                    ...(original.retainedMouse ?? []).map(
                      (name) =>
                        `「${name}」的旧版鼠标输入已由上层电路接线控制，原版中会保留这些接线。`,
                    ),
                  ].join("") || "解压后直接打开电路即可运行。",
              blocked,
            )}
            {option(
              "vibe",
              "Vibe Logisim",
              "保留元件设置、素材和组件库，可继续编辑。",
            )}
          </div>
        )}
        {!original && <p>将「{doc.name}」及所需资源导出为 ZIP 工程包。</p>}
        {plan.incomplete && target === "vibe" && (
          <div className="project-export-warning" role="alert">
            <TriangleAlert size={16} aria-hidden />
            <span>未能读取完整的作品设置，导出后请核对作品排版。</span>
          </div>
        )}
        {error && (
          <p role="alert" className="dialog-error">
            {error}
          </p>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="soft" color="gray" disabled={busy} onClick={onClose}>
          取消
        </Button>
        <Button
          disabled={busy || (!error && !target)}
          onClick={() => void submit()}
        >
          {error ? "重新检查" : busy ? "正在导出…" : "导出"}
        </Button>
      </DialogFooter>
    </DialogFrame>
  );
}
