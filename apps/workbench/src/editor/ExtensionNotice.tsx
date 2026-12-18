import { useMemo, useState } from "react";
import { Button } from "../design/ui";
import { DialogFrame, DialogBody } from "../shared/Dialog";
import type { CatalogTool } from "../shared/types";

const key = "vibe.extensions.introduction.v1";
let dismissed = false;

function alreadySeen() {
  if (dismissed) return true;
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

// A single introduction to the entire section. It never travels in a file.
export function useExtensionNotice(
  tool: CatalogTool | null,
  cancel: () => void,
) {
  const [seen, setSeen] = useState(false);
  // Another window may have acknowledged it since this canvas mounted.
  const pending = useMemo(
    () => !!tool?.extension && !seen && !alreadySeen(),
    [tool, seen],
  );
  function acknowledge() {
    dismissed = true;
    setSeen(true);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // Keep the in-memory flag when storage is disabled.
    }
  }
  function close() {
    cancel();
    acknowledge();
  }
  const notice = pending && (
    <DialogFrame
      title="注意"
      maxWidth="430px"
      onClose={close}
      footer={
        <Button data-autofocus onClick={acknowledge}>
          知道了
        </Button>
      }
    >
      <DialogBody>
        <p>
          用原版 Logisim 直接打开 .circ 文件时，部分扩展元件可能缺失或显示不全。
        </p>
        {tool?.display ? (
          <p>请保留原文件。用原版覆盖保存会丢失画面设计。</p>
        ) : tool?.button ? (
          <p>用原版覆盖保存后，按钮仍能用鼠标按下，但会丢失键位和外观。</p>
        ) : tool?.mouse ? (
          <p>请保留原文件。用原版覆盖保存会把鼠标输入变成四个普通引脚。</p>
        ) : (
          <p>
            如需用原版 Logisim 打开，请选择
            <span style={{ whiteSpace: "nowrap" }}>「文件 → 导出工程」</span>。
          </p>
        )}
      </DialogBody>
    </DialogFrame>
  );
  return { notice, pending };
}
