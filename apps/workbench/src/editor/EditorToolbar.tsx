import { Button, IconButton } from "../design/ui";
import type { ReactNode } from "react";
import {
  MousePointer2,
  PlusCircle,
  Waypoints,
  Hand,
  MousePointerClick,
  CopyPlus,
  Undo2,
  Redo2,
  Trash2,
  Maximize,
  Minus,
  Plus,
  Grid2X2,
} from "lucide-react";
import type { CatalogTool, Tool } from "../shared/types";
import { bindingLabel } from "../shared/shortcuts";
import { usePartButton, type PartDrag } from "./usePartDrop";
import { PinIcon } from "./ComponentPalette";
import { paletteKey } from "./palette";
import { tip } from "../shared/Tooltips";

interface Props {
  tool: Tool;
  place: CatalogTool | null;
  shortcuts: Record<string, string>;
  pending: number;
  canUndo: boolean;
  canRedo: boolean;
  hasSelection: boolean;
  zoom: number;
  showGrid: boolean;
  parts: CatalogTool[];
  dragTarget?: PartDrag;
  onPart: (part: CatalogTool) => void;
  onBrowse: () => void;
  onTool: (tool: Tool) => void;
  onCancelPlace: () => void;
  onHistory: (op: "undo" | "redo") => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onFit: () => void;
  onZoom: (factor: number) => void;
  onToggleGrid: () => void;
}
// Let Space pan immediately after choosing a tool, without reactivating
// the focused button or placing the part on pointer down.
const focusCanvas = (button: HTMLElement) =>
  button
    .closest(".workspace")
    ?.querySelector<HTMLElement>(".canvas")
    ?.focus({ preventScroll: true });
const actionButton = (
  label: string,
  hint: string,
  shortcut: string | undefined,
  icon: ReactNode,
  action: () => void,
  disabled = false,
) => (
  <IconButton
    {...tip(hint, shortcut)}
    aria-label={label}
    onClick={action}
    disabled={disabled}
  >
    {icon}
  </IconButton>
);

export function EditorToolbar({
  tool,
  place,
  shortcuts,
  pending,
  canUndo,
  canRedo,
  hasSelection,
  zoom,
  showGrid,
  parts,
  dragTarget,
  onPart,
  onBrowse,
  onTool,
  onCancelPlace,
  onHistory,
  onDuplicate,
  onDelete,
  onFit,
  onZoom,
  onToggleGrid,
}: Props) {
  const partButton = usePartButton(dragTarget);
  return (
    <div className="editor-toolbar canvas-tools" aria-label="画布工具">
      <div className="canvas-tool-modes" role="group" aria-label="画布操作方式">
        {(
          [
            [
              "select",
              "选择",
              MousePointer2,
              "拖动端口或线头接线，拖动元件主体移动",
            ],
            [
              "wire",
              "布线",
              Waypoints,
              "拖动松手落线；点击拐弯，Enter 完成，Esc 取消",
            ],
            ["poke", "操作输入", MousePointerClick, "首次点击自动启动仿真"],
            ["pan", "平移", Hand, "也可按住空格"],
          ] as const
        ).map(([id, label, Icon, detail]) => (
          <Button
            variant="ghost"
            color="gray"
            key={id}
            {...tip(detail ? `${label}\n${detail}` : label, shortcuts[id])}
            aria-label={label}
            aria-pressed={tool === id && !place}
            onClick={(event) => {
              onTool(id);
              onCancelPlace();
              focusCanvas(event.currentTarget);
            }}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{id === "poke" ? "交互" : label}</span>
            {shortcuts[id] && <kbd aria-hidden="true">{shortcuts[id]}</kbd>}
          </Button>
        ))}
      </div>
      <div className="canvas-parts" role="group" aria-label="常用元件">
        {parts.map((part) => (
          <Button
            key={paletteKey(part)}
            className={part.pinRole ? "quick-pin" : "quick-gate"}
            variant="ghost"
            color="gray"
            aria-label={`放置${part.label}`}
            aria-pressed={paletteKey(place) === paletteKey(part)}
            {...tip(part.disabled || `放置${part.label}`)}
            disabled={!!part.disabled}
            {...partButton(part, (button) => {
              onPart({ ...part, quick: true });
              focusCanvas(button);
            })}
          >
            {part.pinRole ? (
              <PinIcon output={part.pinRole === "output"} />
            ) : part.icon ? (
              <img src={part.icon} draggable={false} alt="" />
            ) : (
              part.label
            )}
            {part.pinRole && (
              <span>{part.pinRole === "input" ? "输入" : "输出"}</span>
            )}
          </Button>
        ))}
        <Button
          variant="ghost"
          color="gray"
          className="browse-parts"
          aria-label="添加元件"
          {...tip("浏览与搜索元件", shortcuts.palette)}
          onClick={onBrowse}
        >
          <PlusCircle aria-hidden />
          <span>元件</span>
        </Button>
      </div>
      <div className="canvas-tool-actions" role="group" aria-label="电路编辑">
        {actionButton(
          "撤销",
          "撤销上一步改动",
          shortcuts.undo,
          <Undo2 size={16} />,
          () => onHistory("undo"),
          !canUndo || Boolean(pending),
        )}
        {actionButton(
          "重做",
          "重做",
          bindingLabel("Mod+Shift+Z"),
          <Redo2 size={16} />,
          () => onHistory("redo"),
          !canRedo || Boolean(pending),
        )}
        {actionButton(
          "复制并放置选区",
          "复制并放置选区",
          shortcuts.duplicate,
          <CopyPlus size={16} />,
          onDuplicate,
          !hasSelection || Boolean(pending) || Boolean(place),
        )}
        {actionButton(
          "删除选中对象",
          "删除选中对象",
          "Delete",
          <Trash2 size={16} />,
          onDelete,
          !hasSelection || Boolean(pending),
        )}
      </div>
      <div className="canvas-tool-actions" role="group" aria-label="画布视图">
        {actionButton(
          "缩小",
          "缩小",
          undefined,
          <Minus size={16} />,
          () => onZoom(1 / 1.2),
          zoom <= 0.05,
        )}
        <output className="canvas-zoom" aria-label="缩放比例">
          {Math.round(zoom * 100)}%
        </output>
        {actionButton(
          "放大",
          "放大",
          undefined,
          <Plus size={16} />,
          () => onZoom(1.2),
          zoom >= 8,
        )}
        <Button
          variant="ghost"
          color="gray"
          aria-label="适合窗口"
          {...tip("适合窗口", shortcuts.fit)}
          onClick={onFit}
        >
          <Maximize size={16} aria-hidden="true" />
          <span>适合</span>
        </Button>
        <IconButton
          aria-label="网格"
          aria-pressed={showGrid}
          {...tip(showGrid ? "隐藏网格" : "显示网格", shortcuts.grid)}
          onClick={onToggleGrid}
        >
          <Grid2X2 size={16} />
        </IconButton>
      </div>
    </div>
  );
}
