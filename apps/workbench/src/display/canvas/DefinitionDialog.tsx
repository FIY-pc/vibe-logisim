import { useId, useMemo, useRef, useState } from "react";
import { ChevronRight, CodeXml } from "lucide-react";
import { useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { ActionRow, Button, IconButton, TextField } from "../../design/ui";
import { Select } from "../../shared/Select";
import { fullText, tip } from "../../shared/Tooltips";
import { DialogBody, DialogFrame } from "../../shared/Dialog";
import type { Component } from "../../shared/types";
import { displayAttribute } from "../device";
import { editScreen } from "./editScreen";
import {
  parseDisplay,
  validateDisplay,
  type DisplayDefinition,
} from "../studio";

export function DefinitionButton({
  part,
  definition,
}: {
  part: Component;
  definition: DisplayDefinition | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <IconButton
        aria-label="编辑定义…"
        {...tip("编辑画面定义（JSON）")}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <CodeXml />
      </IconButton>
      {open && (
        <DefinitionDialog
          mode="json"
          part={part}
          definition={definition}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

export function InputsButton({
  part,
  definition,
}: {
  part: Component;
  definition: DisplayDefinition;
}) {
  const [open, setOpen] = useState(false);
  const summary = useId();
  const { inputs, update } = definition;
  const count = inputs.length;
  const uniform = inputs.every((port) => port.width === inputs[0].width);
  const pin = (name: string) => <span {...fullText(name)}>{name}</span>;
  return (
    <>
      <div className="display-input-setting">
        <span>输入</span>
        <ActionRow
          aria-label="设置输入…"
          {...tip("设置输入和更新方式")}
          aria-describedby={summary}
          aria-haspopup="dialog"
          onClick={() => setOpen(true)}
        >
          <span id={summary}>
            {count === 0 ? (
              "添加输入…"
            ) : (
              <>
                <span>
                  {count === 1 ? pin(inputs[0].name) : `${count} 路`}
                  {uniform && (
                    <span>
                      · {count > 1 && "每路 "}
                      {inputs[0].width} 位
                    </span>
                  )}
                </span>
                {update !== "live" && (
                  <small>{pin(update.onChange)} 变化时更新</small>
                )}
              </>
            )}
          </span>
          <ChevronRight />
        </ActionRow>
      </div>
      {open && (
        <DefinitionDialog
          mode="inputs"
          part={part}
          definition={definition}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}

function DefinitionDialog({
  mode,
  part,
  definition,
  close,
}: {
  part: Component;
  definition: DisplayDefinition | null;
  mode: "inputs" | "json";
  close: () => void;
}) {
  const { actions } = useWorkbench();
  const view = useView();
  const [original] = useState(() => ({
    scope: view.scope,
    definition,
    text: definition
      ? JSON.stringify(definition, null, 2)
      : displayAttribute(part),
  }));
  const [text, write] = useState(original.text);
  const addFirst = mode === "inputs" && !original.definition?.inputs.length;
  const [ports, setPorts] = useState(() =>
    addFirst ? [{ name: "D0", width: 1 }] : (original.definition?.inputs ?? []),
  );

  const [trigger, setTrigger] = useState(() => {
    const d = original.definition;
    if (!d || d.update === "live") return -1;
    const name = d.update.onChange;
    return d.inputs.findIndex((p) => p.name === name);
  });
  const lastName = useRef<HTMLInputElement>(null);
  const configure = mode === "inputs";
  const [error, report] = useState("");
  const [saving, save] = useState(false);
  const parsed = useMemo(() => {
    try {
      if (!configure) return { next: parseDisplay(text) };
      const next = {
        ...original.definition,
        inputs: ports,
        update: trigger < 0 ? "live" : { onChange: ports[trigger]?.name },
      };
      validateDisplay(next, "inputs");
      return { next };
    } catch (e) {
      return { issue: e instanceof Error ? e.message : String(e) };
    }
  }, [text, configure, ports, trigger, original]);
  const next = parsed.next;
  const stale = view.scope !== original.scope;
  let pinOrderChanged = false;
  const changed =
    next &&
    original.definition?.inputs.flatMap((port, i) => {
      const to = next.inputs[i];
      if (!to) {
        pinOrderChanged = true;
        return [`移除 ${port.name}`];
      }
      if (to.name === port.name)
        return to.width === port.width
          ? []
          : [`${port.name} ${port.width} 位 → ${to.width} 位`];
      // A simple rename leaves the same input at the same pin.
      if (
        next.inputs.some((p) => p.name === port.name) ||
        original.definition?.inputs.some((p) => p.name === to.name)
      )
        pinOrderChanged = true;
      else if (to.width === port.width) return [];
      return [
        `端口 ${i + 1} · ${port.name} (${port.width}) → ${to.name} (${to.width})`,
      ];
    });
  const apply = async () => {
    if (!next || stale || saving) return;
    save(true);
    try {
      await actions.editor.edit(view, editScreen(view, part, next));
      close();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
      save(false);
    }
  };
  return (
    <DialogFrame
      title={configure ? "设置自定义面板输入" : "编辑画面定义"}
      maxWidth={configure ? "480px" : "760px"}
      closeDisabled={saving}
      onClose={close}
      footer={
        <>
          <Button variant="soft" color="gray" onClick={close} disabled={saving}>
            取消
          </Button>
          <Button
            disabled={
              saving ||
              stale ||
              !next ||
              JSON.stringify(next) === JSON.stringify(original.definition)
            }
            onClick={() => void apply()}
          >
            应用到自定义面板
          </Button>
        </>
      }
    >
      <DialogBody>
        {configure ? (
          <fieldset
            className="display-inputs"
            disabled={stale || saving}
            onChange={() => report("")}
          >
            {ports.length > 0 && (
              <>
                <div className="display-buttons">
                  <span>更新画面</span>
                  <Select
                    label="更新画面"
                    value={String(trigger)}
                    options={[
                      { label: "实时", value: "-1" },
                      ...ports.map((p, i) => ({
                        label: (p.name || "第" + (i + 1) + "路") + " 变化时",
                        value: String(i),
                      })),
                    ]}
                    onChange={(v) => {
                      setTrigger(Number(v));
                      report("");
                    }}
                  />
                </div>
                <div className="display-port">
                  <span>端口</span>
                  <span>输入名</span>
                  <span>位宽</span>
                </div>
              </>
            )}
            {ports.map((port, i) => (
              <div className="display-port" key={i}>
                <span>{i + 1}</span>
                <TextField.Root
                  ref={i === ports.length - 1 ? lastName : undefined}
                  data-autofocus={addFirst && i === 0 ? "" : undefined}
                  aria-label={`输入名 ${i + 1}`}
                  maxLength={64}
                  value={port.name}
                  onChange={(e) =>
                    setPorts(
                      ports.map((p, j) =>
                        i === j ? { ...p, name: e.target.value } : p,
                      ),
                    )
                  }
                />
                <TextField.Root
                  aria-label={`位宽 ${i + 1}`}
                  type="number"
                  min={1}
                  max={32}
                  value={port.width || ""}
                  onChange={(e) =>
                    setPorts(
                      ports.map((p, j) =>
                        i === j ? { ...p, width: Number(e.target.value) } : p,
                      ),
                    )
                  }
                />
              </div>
            ))}
            <div className="display-buttons">
              <Button
                variant="soft"
                disabled={ports.length >= 64}
                onClick={() => {
                  let i = ports.length;
                  while (ports.some((p) => p.name === "D" + i)) i++;
                  setPorts([...ports, { name: "D" + i, width: 1 }]);
                  requestAnimationFrame(() => lastName.current?.select());
                }}
              >
                添加输入
              </Button>
              {!!ports.length && (
                <Button
                  variant="ghost"
                  color="gray"
                  onClick={() => {
                    if (trigger === ports.length - 1) setTrigger(-1);
                    setPorts(ports.slice(0, -1));
                  }}
                >
                  移除最后一路
                </Button>
              )}
            </div>
          </fieldset>
        ) : (
          <textarea
            data-autofocus
            className="display-json"
            aria-label="画面定义 JSON"
            spellCheck={false}
            readOnly={saving || stale}
            value={text}
            onChange={(e) => {
              write(e.target.value);
              report("");
            }}
          />
        )}
        {changed?.length ? (
          <p className="part-warning">
            {changed.join("、")}
            {pinOrderChanged &&
              !!view.circuit?.wires.length &&
              "。导线位置不变。"}
          </p>
        ) : null}
        {(stale || parsed.issue || error) && (
          <p role="alert" className="property-error">
            {stale ? "电路已更改，请重新打开定义。" : parsed.issue || error}
          </p>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
