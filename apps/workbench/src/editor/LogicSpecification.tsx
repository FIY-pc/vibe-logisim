import type { RefObject } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { LockKeyhole } from "lucide-react";
import { Button, TextArea, TextField } from "../design/ui";
import type { LogicRead } from "../generated/LogicRead";
import { LogicGateMenu } from "./LogicGateMenu";
import {
  assignedNames,
  halfAdder,
  hasTableDraft,
  names,
  toggleName,
  type LogicFields,
} from "./logicDraft";

export function LogicSpecification({
  sheet,
  fields,
  input,
  inputNames,
  outputNames,
  invalidHeader,
  expressionError,
  applying,
  comparing,
  generatingAvailable,
  change,
  onSwitch,
  onError,
}: {
  sheet: LogicRead;
  fields: LogicFields;
  input: RefObject<HTMLTextAreaElement | null>;
  inputNames: RefObject<HTMLInputElement | null>;
  outputNames: RefObject<HTMLInputElement | null>;
  invalidHeader?: "inputs" | "outputs" | "text";
  expressionError: string;
  applying: boolean;
  comparing: boolean;
  generatingAvailable: boolean;
  change: (patch: Partial<LogicFields>) => void;
  onSwitch: () => void;
  onError: (message: string) => void;
}) {
  const table = fields.mode === "table";
  const hasTable = hasTableDraft(fields);
  function insert(token: string, output = false) {
    if (table) {
      change(
        output
          ? { outputs: toggleName(fields.outputs, token) }
          : { inputs: toggleName(fields.inputs, token) },
      );
      return;
    }
    const field = input.current;
    if (!field) return;
    const { selectionStart: start, selectionEnd: end, value } = field;
    const before = output ? value.trimEnd() : value.slice(0, start);
    const after = output ? "" : value.slice(end);
    // The parser treats adjacent terms as AND. Make that operator explicit
    // to avoid concatenating two chips into an unrelated signal name.
    const join =
      /^[\p{L}!]/u.test(token) &&
      /[\p{L}\p{N}_)']\s*$/u.test(before) &&
      !before.endsWith("\n");
    const prefix = output
      ? before + (before ? "\n" : "") + token + " = "
      : before + (join ? " & " : "") + token;
    const following =
      /^\p{L}/u.test(token) && /^[ \t]*[\p{L}\p{N}_(]/u.test(after)
        ? " & " + after
        : after;
    change({ text: prefix + following });
    field.focus();
    requestAnimationFrame(() =>
      field.setSelectionRange(prefix.length, prefix.length),
    );
  }
  const assigned = assignedNames(table ? "" : fields.text);
  const targets = comparing ? sheet.comparable : sheet.outputs;
  const references = [...assigned].filter(
    (name) => sheet.blank || targets.includes(name),
  );
  // An already driven output can be a requirement or an observed input.
  // Once a target is chosen, also offer the other driven outputs as sources.
  const chosen = table ? new Set(names(fields.outputs)) : assigned;
  const operands = table ? names(fields.inputs) : [];
  function chips(label: string, items: string[], output = false) {
    if (!items.length) return null;
    const selected = names(output ? fields.outputs : fields.inputs);
    return (
      <div className="logic-group">
        <span className="logic-note">{label}</span>
        <div className="logic-chips">
          {items.map((item) => (
            <Button
              key={item}
              aria-label={
                comparing &&
                !output &&
                !assigned.has(item) &&
                targets.includes(item)
                  ? `引用已有信号 ${item}`
                  : undefined
              }
              variant="soft"
              color={table && selected.includes(item) ? undefined : "gray"}
              aria-pressed={table ? selected.includes(item) : undefined}
              disabled={applying}
              onClick={() => insert(item, output)}
            >
              {item}
            </Button>
          ))}
        </div>
      </div>
    );
  }
  return (
    <section className="logic-settings" aria-label="生成规格">
      {(!!sheet.connected.length || !!sheet.comparable.length) && (
        <div className="logic-row">
          {comparing ? (
            <span className="logic-note">填写期望结果，查找不符的输入</span>
          ) : sheet.connected.length ? (
            <div className="logic-protected">
              <LockKeyhole size={15} />
              保留 {sheet.connected.join("、")}
            </div>
          ) : (
            <span className="logic-note">补接未连接的输出</span>
          )}
          {generatingAvailable && !!sheet.comparable.length && (
            <Button variant="ghost" disabled={applying} onClick={onSwitch}>
              {comparing ? "生成组合逻辑…" : "核对已有逻辑…"}
            </Button>
          )}
        </div>
      )}
      {sheet.feedback && (
        <span className="logic-note">
          可能存在反馈回路，已暂停生成。核对时每组输入独立启动，画布结果可能受先前状态影响。
        </span>
      )}
      {comparing && !generatingAvailable && !sheet.feedback && (
        <span className="logic-note">
          没有空输出。要生成新逻辑，请先在画布上放置并命名输出引脚。
        </span>
      )}
      {!comparing && !!sheet.parents.length && (
        <span className="logic-note">
          还将核对本文件的上层电路 {sheet.parents.join("、")}
        </span>
      )}
      {generatingAvailable || comparing ? (
        <>
          <div className="logic-row">
            <SegmentedControl.Root
              aria-label="输入方式"
              value={fields.mode}
              disabled={applying}
              onValueChange={(mode) => {
                change({ mode: mode as LogicFields["mode"] });
              }}
            >
              <SegmentedControl.Item value="expression">
                表达式
              </SegmentedControl.Item>
              <SegmentedControl.Item value="table">
                真值表
              </SegmentedControl.Item>
            </SegmentedControl.Root>
            {!comparing && (
              <LogicGateMenu
                fields={fields}
                applying={applying}
                change={change}
                onError={onError}
              />
            )}
          </div>
          {fields.text.trim() && (hasTable || table) && (
            <span className="logic-note">
              {table
                ? hasTable
                  ? "正在使用真值表。表格和表达式分别保留。"
                  : "此处是独立的表格草稿。要复制表达式的结果，请先预览表达式，再用右侧真值表修改。"
                : "正在使用表达式。切回真值表可继续编辑表格草稿。"}
            </span>
          )}
          {table ? (
            <>
              <label className="logic-group">
                输入顺序
                <TextField.Root
                  ref={inputNames}
                  aria-label="输入顺序"
                  aria-invalid={invalidHeader === "inputs"}
                  value={fields.inputs}
                  maxLength={400}
                  readOnly={applying}
                  placeholder="A B"
                  onChange={(e) => change({ inputs: e.target.value })}
                />
              </label>
              <label className="logic-group">
                输出名称
                <TextField.Root
                  ref={outputNames}
                  aria-label="输出名称"
                  aria-invalid={invalidHeader === "outputs"}
                  value={fields.outputs}
                  maxLength={320}
                  readOnly={applying}
                  placeholder="S C"
                  onChange={(e) => change({ outputs: e.target.value })}
                />
              </label>
              <span className="logic-note">
                名称用空格分开。改变输入顺序后，需重新填写真值。
                {!comparing &&
                  names(fields.outputs).length > 1 &&
                  " 各列独立生成。要引用其他输出，请用表达式。"}
              </span>
            </>
          ) : (
            <>
              <label className="logic-group">
                {comparing ? "期望逻辑，每行一个输出" : "每行一个输出"}
                <TextArea
                  ref={input}
                  aria-label="逻辑表达式"
                  aria-invalid={!!expressionError}
                  aria-describedby={
                    expressionError ? "logic-expression-error" : undefined
                  }
                  value={fields.text}
                  readOnly={applying}
                  spellCheck={false}
                  maxLength={8192}
                  className="logic-expression"
                  placeholder={
                    sheet.blank
                      ? halfAdder
                      : "输出名 = 信号 & 输入名\n点下方名称可插入"
                  }
                  onChange={(e) => change({ text: e.target.value })}
                />
                {expressionError && (
                  <span role="alert" id="logic-expression-error">
                    {expressionError}
                  </span>
                )}
              </label>
              <div className="logic-chips">
                {["& 与", "| 或", "^ 异或", "! 非"].map((label) => (
                  <Button
                    key={label}
                    variant="ghost"
                    color="gray"
                    disabled={applying}
                    onClick={() =>
                      insert(label[0] === "!" ? "!" : " " + label[0] + " ")
                    }
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <span className="logic-note">
                {comparing
                  ? "可引用前面输出的期望值。"
                  : "引用前面定义的输出，就能共用这条信号。"}
              </span>
              {chips("引用本次输出", references)}
            </>
          )}
          {sheet.blank ? (
            <span className="logic-note">
              空白电路将按名称新建输入和输出引脚。支持 10 个单比特输入、8
              个输出。
            </span>
          ) : (
            <>
              {chips(
                comparing ? "要核对的输出" : "可补接的输出",
                targets.filter(
                  (name) => !assigned.has(name) && !operands.includes(name),
                ),
                true,
              )}
              {chips(
                "已有信号",
                sheet.signals.filter(
                  (name) =>
                    !chosen.has(name) &&
                    (!comparing ||
                      !targets.includes(name) ||
                      !!chosen.size ||
                      operands.includes(name)),
                ),
              )}
              {chips("输入引脚", sheet.inputs)}
            </>
          )}
        </>
      ) : (
        <div>没有空输出。请先在画布上放置并命名一个未接线的输出引脚。</div>
      )}
    </section>
  );
}
