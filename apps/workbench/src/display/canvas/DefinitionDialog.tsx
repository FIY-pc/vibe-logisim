import { useMemo, useRef, useState } from "react";
import { CodeXml, Settings2 } from "lucide-react";
import { useView } from "../../app/hooks";
import { useWorkbench } from "../../app/provider";
import { Button, TextField } from "../../design/ui";
import { Select } from "../../shared/Select";
import { DialogBody, DialogFrame } from "../../shared/Dialog";
import type { Component } from "../../shared/types";
import { displayAttribute, editDisplay } from "../device";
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
  const [mode, setMode] = useState<"inputs" | "json">();
  return (
    <>
      <div className="display-buttons">
        {definition && (
          <Button variant="soft" color="gray" onClick={() => setMode("inputs")}>
            <Settings2 size={14} /> 设置输入…
          </Button>
        )}
        <Button variant="ghost" color="gray" onClick={() => setMode("json")}>
          <CodeXml size={14} />
          编辑定义…
        </Button>
      </div>
      {mode && (
        <DefinitionDialog
          mode={mode}
          part={part}
          definition={definition}
          close={() => setMode(undefined)}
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
  const [ports, setPorts] = useState(original.definition?.inputs ?? []);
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
      validateDisplay(next);
      return { next };
    } catch (e) {
      return { issue: e instanceof Error ? e.message : String(e) };
    }
  }, [text, configure, ports, trigger, original]);
  const next = parsed.next;
  const stale = view.scope !== original.scope;
  const changed =
    next &&
    original.definition?.inputs.flatMap((port, i) => {
      const to = next.inputs[i];
      if (to?.name === port.name && to.width === port.width) return [];
      return [
        `${port.name} (${port.width}) → ${to ? to.name + " (" + to.width + ")" : "移除"}`,
      ];
    });
  const apply = async () => {
    if (!next || stale || saving) return;
    save(true);
    try {
      await actions.editor.edit(view, editDisplay(part, next));
      close();
    } catch (e) {
      report(e instanceof Error ? e.message : String(e));
      save(false);
    }
  };
  return (
    <DialogFrame
      title={configure ? "设置显示器输入" : "编辑画面定义"}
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
            应用到显示器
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
            <div className="display-port">
              <span>端口</span>
              <span>输入名</span>
              <span>位宽</span>
            </div>
            {ports.map((port, i) => (
              <div className="display-port" key={i}>
                <span>{i + 1}</span>
                <TextField.Root
                  ref={i === ports.length - 1 ? lastName : undefined}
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
            输入从上到下按顺序接线，已有导线留在原位。{changed.join("、")}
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
