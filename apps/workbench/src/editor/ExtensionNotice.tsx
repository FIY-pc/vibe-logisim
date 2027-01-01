import { useMemo, useState } from "react";
import { Button } from "../design/ui";
import { DialogFrame, DialogBody } from "../shared/Dialog";
import type { CatalogTool, Circuit, Document, Point } from "../shared/types";
import { negativeDrop, outsideOriginalCanvas } from "./origin";
import type { PlacementTemplate } from "./usePlacement";
import type { Symbols } from "./symbols";

// Acknowledgements belong to the local user and never travel in a file.
function introduction(key: string) {
  let dismissed = false;
  return {
    seen() {
      if (dismissed) return true;
      try {
        return localStorage.getItem(key) === "1";
      } catch {
        return false;
      }
    },
    acknowledge() {
      dismissed = true;
      try {
        localStorage.setItem(key, "1");
      } catch {
        // Keep the in-memory flag when storage is disabled.
      }
    },
  };
}

const extensions = introduction("vibe.extensions.introduction.v1");
const origin = introduction("vibe.negativeCoordinates.introduction.v1");

function CompatibilityDialog({
  tool,
  coordinates,
  onClose,
  acknowledge,
}: {
  tool?: CatalogTool;
  coordinates: boolean;
  onClose: () => void;
  acknowledge: () => void;
}) {
  return (
    <DialogFrame
      title="注意"
      maxWidth="430px"
      onClose={onClose}
      footer={
        <Button data-autofocus onClick={acknowledge}>
          知道了
        </Button>
      }
    >
      <DialogBody>
        {tool && (
          <>
            <p>
              用原版 Logisim 直接打开 .circ
              文件时，部分扩展元件可能缺失或显示不全。
            </p>
            {tool.vram ? (
              <p>
                直接用原版打开时，显存屏只保留接线，无法显示画面。
                要在原版使用，请在「文件 → 导出工程」中选择「原版 Logisim」。
              </p>
            ) : tool.display ? (
              <p>
                自定义面板的画面需要 Vibe
                Logisim。用原版覆盖保存会丢失画面设计。
              </p>
            ) : tool.button ? (
              <p>用原版覆盖保存后，按钮仍能用鼠标按下，但会丢失键位和外观。</p>
            ) : tool.mouse ? (
              <p>
                直接用原版打开时，鼠标输入会显示为四个常量，无法操作。
                要在原版使用，请在「文件 → 导出工程」中选择「原版 Logisim」。
              </p>
            ) : (
              <p>
                如需用原版 Logisim 打开，请先确认对方的版本支持这些元件，再用
                <span style={{ whiteSpace: "nowrap" }}>
                  「文件 → 导出工程」
                </span>
                打包。
              </p>
            )}
          </>
        )}
        {coordinates &&
          (tool ? (
            <p>竖虚线左侧或横虚线上方的电路在原版中也可能显示不全。</p>
          ) : (
            <>
              <p>
                用原版 Logisim
                打开时，竖虚线左侧或横虚线上方的元件和导线可能显示不全。
              </p>
              <p>
                如需在原版中查看完整电路，请将电路放在两条虚线交点的右下方。
              </p>
            </>
          ))}
      </DialogBody>
    </DialogFrame>
  );
}

export function useExtensionNotice(
  tool: CatalogTool | null,
  cancel: () => void,
) {
  const [seen, setSeen] = useState(false);
  const pending = useMemo(
    () => !!tool?.extension && !seen && !extensions.seen(),
    [tool, seen],
  );
  function notice(drop: Point | undefined, template: PlacementTemplate | null) {
    if (!pending || !tool) return null;
    // A first drag may introduce both features. Keep its original drop point
    // until the user acknowledges the single dialog.
    const coordinates =
      !!drop && !origin.seen() && negativeDrop(drop, template);
    function acknowledge() {
      extensions.acknowledge();
      if (coordinates) origin.acknowledge();
      setSeen(true);
    }
    return (
      <CompatibilityDialog
        tool={tool}
        coordinates={coordinates}
        acknowledge={acknowledge}
        onClose={() => {
          cancel();
          acknowledge();
        }}
      />
    );
  }
  return { notice, pending };
}

export function OriginNotice({
  doc,
  circuit,
  symbols,
}: {
  doc: Document;
  circuit: Circuit;
  symbols: Symbols;
}) {
  const [seen, setSeen] = useState(origin.seen);
  const warn = useMemo(
    () =>
      !seen && !origin.seen() && outsideOriginalCanvas(doc, circuit, symbols),
    [doc, circuit, seen, symbols.version],
  );
  if (!warn) return null;
  function acknowledge() {
    origin.acknowledge();
    setSeen(true);
  }
  return (
    <CompatibilityDialog
      coordinates
      acknowledge={acknowledge}
      onClose={acknowledge}
    />
  );
}
