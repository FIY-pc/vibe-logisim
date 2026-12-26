import { fieldHistory } from "../shared/fieldHistory";
import {
  lazy,
  Suspense,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { SegmentedControl } from "@radix-ui/themes";
import { LockKeyhole, PanelRightOpen, Parentheses } from "lucide-react";
import { Button, IconButton, TextField } from "../design/ui";
import type { LogicRead } from "../../../../sdk/typescript/index.ts";
import { LogicGateMenu } from "./LogicGateMenu";
import { blankPage, canConnect } from "./logicEntry";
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
  tableEditor?: ReactNode;
  invalidHeader?: "inputs" | "outputs" | "text";
  expressionError: string;
  applying: boolean;
  comparing: boolean;
  nameField: RefObject<HTMLInputElement | null>;
  showOriginal: boolean;
  toggleOriginal: () => void;
  change: (patch: Partial<LogicFields>) => void;
  onError: (message: string) => void;
  onOverflow: () => void;
}

export function LogicSpecification({
  sheet: source,
  fields,
  input,
  session,
  inputNames,
  outputNames,
  invalidHeader,
  tableEditor,
  expressionError,
  applying,
  comparing,
  nameField,
  showOriginal,
  toggleOriginal,
  change,
  onError,
  onOverflow,
}: Props) {
  const sheet = fields.newPage ? blankPage : source;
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
      {!comparing && !source.blank && (
        <div className="logic-destination">
          {canConnect(source) ? (
            <SegmentedControl.Root
              aria-label="生成位置"
              value={fields.newPage ? "new" : "current"}
              disabled={applying}
              onValueChange={(value) => change({ newPage: value === "new" })}
            >
              <SegmentedControl.Item value="new">
                新建子电路
              </SegmentedControl.Item>
              <SegmentedControl.Item value="current">
                接到现有引脚
              </SegmentedControl.Item>
            </SegmentedControl.Root>
          ) : (
            <span>新建子电路</span>
          )}
          {fields.newPage && (
            <TextField.Root
              {...fieldHistory}
              aria-label="子电路名称"
              placeholder="子电路名称"
              ref={nameField}
              value={fields.pageName ?? ""}
              onChange={(e) => change({ pageName: e.target.value })}
            />
          )}
        </div>
      )}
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
          可能存在反馈回路。每组输入独立核对，画布结果可能受先前状态影响。
        </div>
      )}
      {table ? (
        <>
          <div className="logic-headings">
            <label className="logic-group">
              输入顺序
              <TextField.Root
                {...fieldHistory}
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
                {...fieldHistory}
                ref={outputNames}
                aria-label="输出名称"
                aria-invalid={invalidHeader === "outputs"}
                value={fields.outputs}
                maxLength={320}
                placeholder="Y"
                onChange={(e) => change({ outputs: e.target.value })}
              />
            </label>
          </div>
          {tableEditor}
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
                key={sheet.blank ? "standalone" : "existing"}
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
      </div>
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
      {!comparing && !!sheet.connected.length && (
        <div className="logic-edit-context logic-protected">
          <LockKeyhole size={14} aria-hidden /> 保留{" "}
          {sheet.connected.join("、")}
        </div>
      )}
    </section>
  );
}
