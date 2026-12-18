import { Image as ImageIcon, Trash2, X } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { currentView } from "../app/view";
import { Button, IconButton } from "../design/ui";
import { importDisplayImage } from "../display/canvas/resources";
import { readDroppedPicture } from "../display/studio/usePictureDrop";
import { isComposing } from "../shared/shortcuts";
import type { Component, Document } from "../shared/types";
import { blankButton, buttonData, type ButtonDefinition } from "./button";
import { buttonKeyName, recordableKey } from "./buttonKeys";
import "./button.css";

export async function importButtonIcon(doc: Document, source: File | string) {
  const file =
    typeof source === "string" ? await readDroppedPicture(source) : source;
  const { path } = await importDisplayImage(doc, file);
  return path;
}

const colors = [
  [blankButton.color, "浅灰"],
  ["#3261cd", "蓝色"],
  ["#128066", "绿色"],
  ["#f4b839", "黄色"],
  ["#dc493c", "红色"],
];

function Colors({
  color,
  choose,
}: {
  color: string;
  choose: (color: string) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const custom = !colors.some(([c]) => c === color);
  const picked = useEffectEvent(choose);
  useEffect(() => {
    const input = picker.current!;
    // Native change fires at confirmation. React onChange also receives
    // intermediate input events while dragging in the color picker.
    const confirm = () => picked(input.value);
    input.addEventListener("change", confirm);
    return () => input.removeEventListener("change", confirm);
  }, [color]);
  return (
    <div className="button-colors" role="group" aria-label="按钮颜色">
      {colors.map(([c, name]) => (
        <button
          type="button"
          key={c}
          aria-label={name}
          data-tip={name}
          aria-pressed={c === color}
          style={{ backgroundColor: c }}
          onClick={() => choose(c)}
        />
      ))}
      <div className="button-custom-color" data-current={custom}>
        {custom && <span style={{ backgroundColor: color }} />}
        <input
          key={color}
          ref={picker}
          type="color"
          aria-label="自定颜色"
          data-tip="自定颜色"
          defaultValue={color}
        />
      </div>
    </div>
  );
}

function KeyPicker({
  component,
  code,
  bind,
}: {
  component: Component;
  code?: string;
  bind: (code?: string) => void;
}) {
  const { circuit, doc } = useView();
  const assigned = useMemo(() => {
    const result = new Map<string, string>();
    for (const part of circuit?.components ?? []) {
      if (part.id === component.id) continue;
      const other = doc && buttonData(doc, part);
      if (other?.key) result.set(other.key, other.label);
    }
    return result;
  }, [circuit, component.id, doc]);
  const [listening, listen] = useState(false);
  const [issue, report] = useState("");
  const held = useRef<string | undefined>(undefined);
  function cancel() {
    held.current = undefined;
    listen(false);
    report("");
  }
  function conflict(candidate: string) {
    const label = assigned.get(candidate);
    if (label === undefined) return "";
    const owner = label ? "「" + label + "」" : "另一个按钮";
    return buttonKeyName(candidate) + "已绑定到" + owner + "，请换一个键。";
  }
  const message = issue || (!listening && code && conflict(code));
  return (
    <>
      <div className="button-key" role="group" aria-label="键盘">
        键盘
        <div>
          <Button
            variant="outline"
            color={listening ? undefined : "gray"}
            aria-pressed={listening}
            data-tip={
              listening ? "按 Esc 取消" : "绑定字母、数字、方向键或空格"
            }
            onClick={(e) => {
              if (listening) return cancel();
              e.currentTarget.focus({ preventScroll: true });
              listen(true);
            }}
            onBlur={cancel}
            onKeyDown={(e) => {
              if (!listening || e.key === "Tab") return;
              e.stopPropagation();
              if (isComposing(e.nativeEvent)) return;
              e.preventDefault();
              if (e.key === "Escape") return cancel();
              if (held.current || e.repeat) return;
              if (!recordableKey(e.nativeEvent))
                return report("请单独按字母、数字、方向键或空格。");
              const taken = conflict(e.code);
              report(taken);
              if (!taken) held.current = e.code;
            }}
            onKeyUp={(e) => {
              if (e.code !== held.current) return;
              e.stopPropagation();
              e.preventDefault();
              cancel();
              if (e.code !== code) bind(e.code);
            }}
          >
            {listening ? "请按键" : buttonKeyName(code) || "绑定按键"}
          </Button>
          {code && (
            <IconButton
              aria-label="解除按键"
              data-tip="解除按键"
              onClick={() => bind()}
            >
              <X />
            </IconButton>
          )}
        </div>
      </div>
      {message && (
        <div className="property-error" role="alert">
          {message}
        </div>
      )}
    </>
  );
}

export function ButtonInspector({
  component,
  definition,
  onChange,
  onDelete,
}: {
  component: Component;
  definition: ButtonDefinition;
  onChange: (next: ButtonDefinition) => void | Promise<void>;
  onDelete: () => void | Promise<void>;
}) {
  const { doc, scope } = useView();
  const { stores } = useWorkbench();
  const input = useRef<HTMLInputElement>(null);
  const [error, report] = useState("");
  const [loading, setLoading] = useState(false);
  const { icon, key } = definition;
  const color = definition.color.toLowerCase();

  async function apply(action: () => void | Promise<void>) {
    report("");
    try {
      await action();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
    }
  }
  function update(change: Partial<ButtonDefinition>) {
    void apply(() => onChange({ ...definition, ...change }));
  }
  async function load(file: File) {
    if (!doc || loading) return;
    setLoading(true);
    const opening = stores.documents.getState().opening(doc.id);
    await apply(async () => {
      const path = await importButtonIcon(doc, file);
      if (!input.current || path === icon) return;
      const latest = currentView(stores);
      if (
        latest.scope !== scope ||
        latest.doc?.path !== doc.path ||
        opening !== stores.documents.getState().opening(doc.id)
      )
        throw Error("导入期间电路已更改，请重新选择图标。");
      await onChange({ ...definition, icon: path });
    });
    setLoading(false);
  }
  return (
    <>
      <div className="panel-heading">按钮</div>
      <div className="inspector-content button-properties">
        <KeyPicker
          component={component}
          code={key}
          bind={(key) => update({ key })}
        />
        <Colors
          color={color}
          choose={(c) => {
            if (c !== color) update({ color: c });
          }}
        />
        <div className="button-actions">
          <input
            ref={input}
            hidden
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="选择图标"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              e.currentTarget.value = "";
              if (file) void load(file);
            }}
          />
          <Button
            color="gray"
            variant="ghost"
            disabled={loading}
            onClick={() => input.current?.click()}
          >
            <ImageIcon />
            {icon ? "换图标" : "图标"}
          </Button>
          {icon && (
            <IconButton
              aria-label="移除图标"
              data-tip="移除图标"
              onClick={() => update({ icon: undefined })}
            >
              <X />
            </IconButton>
          )}
          <Button
            color="gray"
            variant="ghost"
            onClick={() => void apply(onDelete)}
          >
            <Trash2 />
            删除
          </Button>
        </div>
        {error && (
          <div className="property-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </>
  );
}
