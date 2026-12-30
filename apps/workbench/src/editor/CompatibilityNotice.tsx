import { useMemo, useState } from "react";
import { Button } from "../design/ui";
import { DialogBody, DialogFooter, DialogFrame } from "../shared/Dialog";
import type { Circuit, Document } from "../shared/types";
import type { CompatibilityIssue } from "../workspace/documents";
import { componentLabel } from "./componentLabels";
import type { Symbols } from "./symbols";

export function CompatibilityNotice({
  issue,
  doc,
  circuit,
  symbols,
}: {
  issue?: CompatibilityIssue;
  doc: Document;
  circuit: Circuit;
  symbols: Symbols;
}) {
  const [open, setOpen] = useState(false);
  const legacy = symbols.requiredRuntime === "2.15";
  const { count, kinds } = useMemo(() => {
    const kinds = new Map<string, number>();
    let count = 0;
    for (const component of circuit.components) {
      const entry = symbols.get(component);
      if (entry?.picture !== null) continue;
      const label = componentLabel(doc, component);
      kinds.set(label, (kinds.get(label) ?? 0) + 1);
      count++;
    }
    return { count, kinds };
  }, [doc, circuit, symbols.version]);
  if (!count) return null;
  return (
    <>
      <div
        className="source-notice"
        role="status"
        data-compatibility-warning=""
      >
        <span>
          {legacy
            ? `有 ${count} 个元件需要 Logisim 2.15 才能显示。`
            : `${issue === "incomplete" ? "兼容包不可用。" : ""}此电路有 ${count} 个元件无法显示，需用原版 Logisim 检查。`}
        </span>
        <Button color="gray" variant="ghost" onClick={() => setOpen(true)}>
          如何打开
        </Button>
      </div>
      {open && (
        <DialogFrame
          title={legacy ? "使用 Logisim 2.15" : "用原版 Logisim 打开"}
          maxWidth="450px"
          onClose={() => setOpen(false)}
        >
          <DialogBody>
            {legacy ? (
              <>
                <p>
                  红色虚线框内的元件仍在工程里。2.15 和 2.16
                  的部分引脚和触发方式不同，请用原版 Logisim 2.15 打开此文件。
                </p>
                <p>
                  要在工作台中使用，请将环境变量{" "}
                  <code>VIBE_LOGISIM_LEGACY_JAR</code> 设为可信的 2.15
                  运行文件的完整路径，再重启应用。
                </p>
              </>
            ) : (
              <p>
                红色虚线框内的元件仍在工程里。可以用完整版重新打开，检查接线和仿真结果。
              </p>
            )}
            {issue && issue !== "unavailable" && (
              <>
                <strong>为便携版加装兼容包</strong>
                {issue === "incomplete" && (
                  <p>
                    当前兼容包不完整或版本不匹配。请先移走旧的兼容包文件夹。
                  </p>
                )}
                <p>
                  关闭应用，将同版本、同平台的兼容包解压到便携版的{" "}
                  <code>resources/workbench</code> 目录。确认其中有{" "}
                  <code>compatibility</code> 文件夹，再启动应用。
                </p>
              </>
            )}
            <strong>受影响的元件</strong>
            <ul>
              {Array.from(kinds, ([label, n]) => (
                <li key={label}>
                  {label} × {n}
                </li>
              ))}
            </ul>
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => setOpen(false)}>知道了</Button>
          </DialogFooter>
        </DialogFrame>
      )}
    </>
  );
}
