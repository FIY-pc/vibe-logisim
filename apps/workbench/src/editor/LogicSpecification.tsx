import { lazy, Suspense, useState, type RefObject } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { LockKeyhole, PanelRightOpen, Parentheses } from "lucide-react";
import { Button, IconButton, TextField } from "../design/ui";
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
import type { ExpressionHandle, ExpressionSession } from "./LogicExpression";
import {
  assignedEnd,
  availableReferences,
  insertName,
  lineAt,
} from "./logicInsertion";

const LogicExpression = lazy(() => import("./LogicExpression"));

interface Props {
  sheet: LogicRead;
  fields: LogicFields;
  input: RefObject<ExpressionHandle | null>;
  session: RefObject<ExpressionSession>;
  inputNames: RefObject<HTMLInputElement | null>;
  outputNames: RefObject<HTMLInputElement | null>;
  invalidHeader?: "inputs" | "outputs" | "text";
  expressionError: string;
  applying: boolean;
  comparing: boolean;
  generatingAvailable: boolean;
  showOriginal: boolean;
  toggleOriginal: () => void;
  change: (patch: Partial<LogicFields>) => void;
  onSwitch: () => void;
  onError: (message: string) => void;
  onOverflow: () => void;
}

export function LogicSpecification({
  sheet,
  fields,
  input,
  session,
  inputNames,
  outputNames,
  invalidHeader,
  expressionError,
  applying,
  comparing,
  generatingAvailable,
  showOriginal,
  toggleOriginal,
  change,
  onSwitch,
  onError,
  onOverflow,
}: Props) {
  const [range, setRange] = useState({ from: 0, to: 0 });
  const table = fields.mode === "table";
  const hasTable = hasTableDraft(fields);
  const { text } = fields;
  const assigned = assignedNames(table ? "" : text);
  const targets = comparing ? sheet.comparable : sheet.outputs;
  const chosen = table ? new Set(names(fields.outputs)) : assigned;
  const operands = table ? names(fields.inputs) : [];
  const choices = targets.filter(
    (name) => !assigned.has(name) && !operands.includes(name),
  );
  const signals = sheet.signals.filter(
    (name) =>
      !chosen.has(name) &&
      (!comparing ||
        !targets.includes(name) ||
        !!chosen.size ||
        operands.includes(name)),
  );
  const current = lineAt(text, range);
  const rhs = /[=＝]/.test(text.slice(current.start, range.from));
  const references = availableReferences(text, current.start).filter(
    (name) => sheet.blank || targets.includes(name),
  );
  function insert(token: string, output = false) {
    if (table) {
      change(
        output
          ? { outputs: toggleName(fields.outputs, token) }
          : { inputs: toggleName(fields.inputs, token) },
      );
      return;
    }
    if (output) {
      const at = assignedEnd(text, token);
      if (at !== undefined) {
        input.current?.select(at, at);
        return;
      }
    }
    const edit = insertName(text, range, token, output);
    input.current?.replace(edit.from, edit.to, edit.insert, edit.caret);
  }
  function chips(label: string, items: string[], output = false) {
    if (!items.length) return null;
    const selected = names(output ? fields.outputs : fields.inputs);
    return (
      <div className="logic-signals">
        <span className="logic-note">{label}</span>
        <div className="logic-chips">
          {items.map((item) => (
            <Button
              key={item}
              aria-label={
                output && assigned.has(item)
                  ? "定位输出 " + item
                  : comparing &&
                      !output &&
                      !assigned.has(item) &&
                      targets.includes(item)
                    ? "引用已有信号 " + item
                    : undefined
              }
              variant="soft"
              color={
                (table && selected.includes(item)) ||
                (output && assigned.has(item))
                  ? undefined
                  : "gray"
              }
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
    <section
      className="logic-settings"
      aria-label={comparing ? "核对要求" : "生成规格"}
    >
      <div className="logic-row">
        <SegmentedControl.Root
          aria-label="输入方式"
          value={fields.mode}
          disabled={applying}
          onValueChange={(mode) =>
            change({ mode: mode as LogicFields["mode"] })
          }
        >
          <SegmentedControl.Item value="expression">
            表达式
          </SegmentedControl.Item>
          <SegmentedControl.Item value="table">真值表</SegmentedControl.Item>
        </SegmentedControl.Root>
        <div className="logic-chips">
          {!table && !sheet.blank && !showOriginal && (
            <Button color="gray" variant="ghost" onClick={toggleOriginal}>
              <PanelRightOpen aria-hidden />
              查看原图
            </Button>
          )}
          {!comparing && (
            <LogicGateMenu
              fields={fields}
              applying={applying}
              change={change}
              onError={onError}
            />
          )}
        </div>
      </div>
      {sheet.feedback && (
        <div className="logic-caution">
          可能存在反馈回路，已暂停生成。核对时每组输入独立启动，画布结果可能受先前状态影响。
        </div>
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
              placeholder="S C"
              onChange={(e) => change({ outputs: e.target.value })}
            />
          </label>
          <span className="logic-note">
            名称用空格分开，每种输入顺序单独保留真值。
            {!comparing &&
              chosen.size > 1 &&
              "各列独立生成，引用前面的输出请用表达式。"}
          </span>
        </>
      ) : (
        <>
          <div className="logic-group logic-equations">
            {sheet.blank ? (
              <div className="logic-row">
                <span>每行一个输出</span>
                {!text.trim() && (
                  <Button
                    variant="ghost"
                    onClick={() =>
                      input.current?.replace(0, text.length, halfAdder)
                    }
                  >
                    填入半加器示例
                  </Button>
                )}
              </div>
            ) : (
              chips(comparing ? "核对输出" : "可接输出", targets, true)
            )}
            <Suspense
              fallback={
                <div className="logic-expression" role="status">
                  正在打开编辑器…
                </div>
              }
            >
              <LogicExpression
                ref={input}
                session={session}
                error={expressionError}
                initial={text}
                hint={
                  sheet.blank
                    ? halfAdder
                    : comparing
                      ? "输出名 = 期望表达式，每行一个输出"
                      : "输出名 = 信号 & 输入名，每行一个输出"
                }
                onChange={(value) => change({ text: value })}
                onSelection={setRange}
                onOverflow={onOverflow}
              />
            </Suspense>
            {expressionError && (
              <span role="alert" id="logic-expression-error">
                {expressionError}
              </span>
            )}
          </div>
          <div className="logic-chips logic-operators">
            {["& 与", "| 或", "^ 异或", "! 非"].map((label) => (
              <Button
                key={label}
                variant="ghost"
                color="gray"
                onClick={() =>
                  insert(label[0] === "!" ? "!" : " " + label[0] + " ")
                }
              >
                {label}
              </Button>
            ))}
            <IconButton
              variant="ghost"
              aria-label="加括号"
              onClick={() => {
                const { from, to } = range;
                input.current?.replace(
                  from,
                  to,
                  "(" + text.slice(from, to) + ")",
                  from === to ? from + 1 : to + 2,
                );
              }}
            >
              <Parentheses aria-hidden />
            </IconButton>
          </div>
        </>
      )}
      <div className="logic-operands">
        {table && chips(comparing ? "核对输出" : "可接输出", choices, true)}
        {!sheet.blank && (table || rhs) && chips("输入引脚", sheet.inputs)}
        {!sheet.blank && (table || rhs) && chips("已有信号", signals)}
        {!table &&
          rhs &&
          chips(comparing ? "引用期望值" : "共用输出", references)}
        {!table && !rhs && !sheet.blank && (
          <span className="logic-note">
            点输出名开始填写，再点同一个名称可跳到那一行。
          </span>
        )}
      </div>
      {sheet.blank && (
        <span className="logic-note">
          按名称新建单比特引脚，最多 10 个输入、8 个输出。
        </span>
      )}
      {text.trim() && (hasTable || table) && (
        <span className="logic-note">
          {table
            ? hasTable
              ? "表达式草稿单独保留。"
              : "从表达式复制真值，请先预览表达式，再从详情中选择真值表。"
            : "真值表草稿单独保留。"}
        </span>
      )}
      {!comparing && !!sheet.parents.length && (
        <span className="logic-note">
          还将核对当前文件的上层电路 {sheet.parents.join("、")}
        </span>
      )}
      {((!comparing && !!sheet.connected.length) ||
        (generatingAvailable && !!sheet.comparable.length)) && (
        <div className="logic-row logic-edit-context">
          {!comparing && !!sheet.connected.length && (
            <div className="logic-protected">
              <LockKeyhole size={14} aria-hidden /> 保留{" "}
              {sheet.connected.join("、")}
            </div>
          )}
          {generatingAvailable && !!sheet.comparable.length && (
            <Button variant="ghost" onClick={onSwitch}>
              {comparing ? "生成组合逻辑…" : "核对已有逻辑…"}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
