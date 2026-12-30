import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Button } from "../design/ui";
import { Checkbox } from "../shared/Checkbox";
import { DialogBody, DialogFooter, DialogFrame } from "../shared/Dialog";
import type { Document } from "../shared/types";
import { previewProjectExport, type ExportPlan } from "./projectExport";

export function ProjectExportDialog({
  doc,
  onClose,
  onExport,
}: {
  doc: Document;
  onClose: () => void;
  onExport: (plan: ExportPlan, includeLogisim: boolean) => Promise<boolean>;
}) {
  const [plan, setPlan] = useState<ExportPlan | null>(null);
  const [checked, setChecked] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    setPlan(null);
    setError("");
    void previewProjectExport(doc)
      .then((result) => {
        if (live) setPlan(result);
      })
      .catch((cause) => {
        if (live)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision, doc.path, attempt]);

  const includeLogisim = checked && !!plan?.logisim;
  const blocker =
    includeLogisim && plan?.logisim?.status === "unavailable"
      ? plan.logisim.reason
      : null;
  const save = async () => {
    if (!plan || busy || blocker || error) return;
    setBusy(true);
    try {
      if (await onExport(plan, includeLogisim)) onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogFrame
      title="导出工程"
      aria-label="导出工程"
      maxWidth="600px"
      className="project-export"
      closeDisabled={busy}
      onClose={onClose}
    >
      <DialogBody
        data-autofocus
        tabIndex={-1}
        onKeyDown={(event) => {
          if (
            event.target === event.currentTarget &&
            event.key === "Enter" &&
            !event.repeat &&
            !event.nativeEvent.isComposing
          )
            void save();
        }}
      >
        {error ? (
          <p role="alert" className="dialog-error">
            {error}
          </p>
        ) : !plan ? (
          <p role="status" className="muted">
            正在检查工程…
          </p>
        ) : (
          <>
            {plan.logisim ? (
              <>
                <label className="project-export-option">
                  <Checkbox
                    checked={checked}
                    onCheckedChange={setChecked}
                    disabled={busy}
                  />
                  附带原版 Logisim-ITA 2.16 可运行版本
                </label>
                {blocker ? (
                  <div className="project-export-warning" role="alert">
                    <TriangleAlert size={16} aria-hidden />
                    <span>{blocker}。取消勾选可仅导出 Vibe Logisim 版。</span>
                  </div>
                ) : (
                  <p className="project-export-hint">
                    {checked
                      ? "导出包将包含 project/（供 Vibe Logisim 继续编辑）和 logisim/（供原版 Logisim 直接打开运行）。"
                      : "仅导出可用 Vibe Logisim 继续编辑的工程。"}
                  </p>
                )}
              </>
            ) : (
              <p>将「{doc.name}」及所需资源导出为 ZIP 工程包。</p>
            )}
            {plan.incomplete && (
              <div className="project-export-warning" role="alert">
                <TriangleAlert size={16} aria-hidden />
                <span>未能读取完整的作品设置，导出后请核对作品排版。</span>
              </div>
            )}
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button variant="soft" color="gray" disabled={busy} onClick={onClose}>
          取消
        </Button>
        {error ? (
          <Button onClick={() => setAttempt((n) => n + 1)}>重新检查</Button>
        ) : (
          <Button
            disabled={!plan || busy || !!blocker}
            onClick={() => void save()}
          >
            {busy ? "正在导出…" : "导出"}
          </Button>
        )}
      </DialogFooter>
    </DialogFrame>
  );
}
