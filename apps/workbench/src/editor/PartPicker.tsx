import { Popover } from "@radix-ui/themes";
import { useRef } from "react";
import type { CatalogTool, Point } from "../shared/types";
import { keepKeys } from "../shared/layer";
import { preventComposingDismiss } from "../shared/shortcuts";
import { PaletteRegion } from "./PaletteRegion";

export function PartPicker({
  anchor,
  onSelect,
  close,
  restoreFocus,
}: {
  anchor: Point;
  onSelect: (tool: CatalogTool) => void;
  close: () => void;
  restoreFocus: () => void;
}) {
  const origin = useRef({
    getBoundingClientRect: () => new DOMRect(anchor.x, anchor.y, 0, 0),
  });
  return (
    <Popover.Root open modal onOpenChange={(open) => !open && close()}>
      <Popover.Anchor virtualRef={origin} />
      <Popover.Content
        aria-label="在此添加元件"
        size="1"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        onKeyDown={keepKeys}
        onEscapeKeyDown={preventComposingDismiss}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          restoreFocus();
        }}
        style={{
          width: "min(288px, calc(100vw - 16px))",
          maxHeight:
            "min(400px, var(--radix-popover-content-available-height))",
          display: "flex",
          flexDirection: "column",
          padding: 0,
          background: "var(--surface)",
        }}
      >
        <PaletteRegion insert={onSelect} />
      </Popover.Content>
    </Popover.Root>
  );
}
