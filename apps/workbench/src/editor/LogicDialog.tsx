import { useEffect, useRef, useState } from "react";
import { SegmentedControl } from "@radix-ui/themes";
import {
  ArrowRight,
  CircuitBoard,
  LoaderCircle,
  LockKeyhole,
  SlidersHorizontal,
} from "lucide-react";
import { useEditor, useSettings, useSimulation, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { currentView } from "../app/view";
import { live, ofView } from "../simulation/store";
import { Button, TextArea, TextField } from "../design/ui";
import type { EditResult } from "../generated/EditResult";
import type { LogicComparison } from "../generated/LogicComparison";
import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicRead } from "../generated/LogicRead";
import { standardGates, type GateOptions } from "../shared/settings";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
} from "../shared/Menu";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import { command, desktop } from "../shared/transport";
import { bindingLabel } from "../shared/shortcuts";
import { tip } from "../shared/Tooltips";
import { LogicPicture, LogicPreviewPanel } from "./LogicPreviewPanel";
import { LogicComparePanel } from "./LogicComparePanel";
import { LogicTable } from "./LogicTable";
import {
  columnKey,
  emptyLogic,
  expressionDraft,
  halfAdder,
  names,
  tableDraft,
  toggleName,
  type LogicFields,
} from "./logicDraft";
import type { LogicTarget } from "./store";

type Review = { draft: LogicDraft; result: LogicPreview };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function LogicDialogRegion() {
  const target = useEditor((s) => s.logicTarget);
  const gates = useSettings((s) => s.gates);
  const { stores } = useWorkbench();
  const [last, setLast] = useState<{
    target: LogicTarget;
    fields: LogicFields;
  }>();
  if (!target) return null;
  // Reopen the same requirement when returning from a repair. Only a
  // read-only check may carry the draft across revisions. Results and
  // apply tokens always belong to a single opening of the dialog.
  const resume =
    last?.target.id === target.id &&
    last.target.circuit === target.circuit &&
    (last.target.revision === target.revision ||
      last.fields.compare === true) &&
    last.target.path === target.path;
  return (
    <LogicDialog
      target={target}
      initial={resume ? last.fields : { ...emptyLogic, ...gates }}
      onClose={(fields) => {
        setLast({ target, fields });
        stores.editor.getState().setLogicTarget(null);
      }}
    />
  );
}

function LogicDialog({
  target,
  initial,
  onClose,
}: {
  target: LogicTarget;
  initial: LogicFields;
  onClose: (fields: LogicFields) => void;
}) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const replayHint = useSimulation((state) => {
    if (view.instance.length) return "请先单独打开此电路";
    if (!state.run) return "";
    if (!ofView(state, view) || state.run.documentPath !== doc?.path)
      return "请先停止其他仿真";
    const frame = live(state, view)?.frame;
    if (!frame) return "等待当前电路的仿真画面";
    if (frame.clock.running) return "请先暂停时钟";
    if (!frame.clock.automatic) return "请先开启自动传播";
    return "";
  });
  const keys = useSettings((s) => s.labels);
  const { id, revision, path } = target;
  const base = { id, revision, circuit: target.circuit };
  const active =
    doc?.id === id &&
    doc.revision === revision &&
    circuit?.name === target.circuit &&
    path === doc.path;
  const [sheet, setSheet] = useState<LogicRead>();
  const [picture, setPicture] = useState("");
  const [pictureFailed, setPictureFailed] = useState(false);
  const [fields, setFields] = useState(initial);
  const defaults = useSettings((s) => s.gates);
  const [review, setReview] = useState<Review>();
  const [comparison, setComparison] = useState<{
    inputs: string[];
    result: LogicComparison;
  }>();
  const checked = !!review || !!comparison;
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"preview" | "apply" | "replay">();
  const applying = pending === "apply" || pending === "replay";
  const input = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLElement>(null);
  const sequence = useRef(0);
  const table = fields.mode === "table";
  const generatingAvailable =
    !sheet?.feedback && (sheet?.blank || !!sheet?.outputs.length);
  const comparing =
    !!sheet?.comparable.length &&
    (!generatingAvailable || fields.compare === true);
  const open = generatingAvailable || comparing;
  const inputNames = useRef<HTMLInputElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sheet) (input.current ?? inputNames.current)?.focus();
  }, [sheet]);
  useEffect(() => {
    if (!checked) return;
    editButton.current?.focus({ preventScroll: true });
    const follow = () => {
      if (window.matchMedia("(max-width: 680px)").matches)
        panel.current?.scrollIntoView({ block: "start" });
    };
    follow();
    window.addEventListener("resize", follow);
    return () => window.removeEventListener("resize", follow);
  }, [checked]);
  useEffect(() => {
    let disposed = false;
    const request = { id, revision, circuit: target.circuit };
    void command<LogicRead>({ op: "logicRead", ...request })
      .then((info) => {
        if (disposed) return;
        setSheet(info);
        if (!info.blank)
          void command<{ image: string }>({ op: "render", ...request })
            .then((r) => {
              if (!disposed) setPicture(r.image);
            })
            .catch(() => {
              if (!disposed) setPictureFailed(true);
            });
      })
      .catch((e) => {
        if (!disposed) setError(message(e));
      });
    return () => {
      disposed = true;
      sequence.current++;
    };
  }, [target]);
  function change(patch: Partial<LogicFields>) {
    if (applying) return;
    sequence.current++;
    setPending(undefined);
    setReview(undefined);
    setComparison(undefined);
    setError("");
    setFields((old) => ({ ...old, ...patch }));
  }
  function remember(gates: GateOptions) {
    try {
      stores.settings.getState().saveGates(gates);
      setError("");
    } catch {
      setError("未能保存默认选项。本次生成仍可使用当前选项。");
    }
  }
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
  async function preview() {
    if (pending || !active || !open) return;
    const serial = ++sequence.current;
    setError("");
    setReview(undefined);
    try {
      const draft = table ? tableDraft(fields) : expressionDraft(fields);
      setPending("preview");
      if (comparing) {
        const result = await command<LogicComparison>({
          op: "logicCompare",
          ...base,
          draft: { ...draft, ...standardGates },
        });
        if (sequence.current === serial)
          setComparison({ inputs: draft.inputs, result });
        return;
      }
      const result = await command<LogicPreview>({
        op: "logicPreview",
        ...base,
        draft,
      });
      if (sequence.current !== serial) return;
      setReview({ draft, result });
    } catch (e) {
      if (sequence.current === serial) setError(message(e));
    } finally {
      if (sequence.current === serial) setPending(undefined);
    }
  }
  async function apply() {
    if (!active || !review || pending) return;
    setPending("apply");
    try {
      const result = await stores.shell.getState().busy(() =>
        command<
          EditResult & {
            historyWarning?: string;
            saveError?: string;
            referenceWarning?: string;
          }
        >({
          op: "logicApply",
          ...base,
          preview_id: review.result.previewId,
        }),
      );
      stores.documents.getState().applyChange(result.change);
      const latest = currentView(stores);
      if (
        latest.doc?.id === id &&
        latest.doc.revision === result.revision &&
        latest.circuit?.name === target.circuit
      ) {
        const editor = stores.editor.getState();
        editor.setPlace(null);
        editor.setTool("select");
        editor.setSelected({
          scope: latest.scope,
          ids: [...result.selection.components, ...result.selection.wires],
        });
        editor.requestFit();
      }
      stores.notices
        .getState()
        .setNotice(
          result.saveError ||
            result.referenceWarning ||
            result.historyWarning ||
            `已生成 ${review.result.functions.map((f) => f.name).join("、")} · ${keys.undo} 撤销本次生成`,
        );
      onClose(fields);
    } catch (e) {
      setError(message(e));
      setPending(undefined);
      setReview(undefined);
    }
  }
  async function replay(row: number) {
    if (!active || pending || replayHint || !comparison) return;
    const { result } = comparison;
    const { inputComponents, failures, outputs } = result;
    if (!failures.includes(row) || !inputComponents.length) return;
    const latest = currentView(stores);
    if (
      latest.scope !== view.scope ||
      latest.doc?.path !== path ||
      latest.doc?.revision !== revision ||
      latest.instance.length
    )
      return;
    const pins = Object.fromEntries(
      inputComponents.map((component, i) => [
        component,
        !!((row >> (inputComponents.length - i - 1)) & 1),
      ]),
    );
    setPending("replay");
    setError("");
    try {
      const components = await actions.simulation.setInputs(latest, pins);
      const changed = outputs.find(
        (o) => o.actual[row] !== components[o.component]?.ports[0],
      );
      if (changed) {
        const actual = components[changed.component]?.ports[0] ?? "未读到";
        setError(
          `已设置输入。画布上 ${changed.name} 为 ${actual}，独立核对时为 ${changed.actual[row]}。请检查反馈或先前的运行状态。`,
        );
        return;
      }
      const current = currentView(stores);
      if (
        current.scope !== latest.scope ||
        current.doc?.path !== path ||
        current.doc?.revision !== revision
      )
        return;
      const failed = outputs.filter(
        (o) => o.expected[row] !== "x" && o.expected[row] !== o.actual[row],
      );
      const editor = stores.editor.getState();
      editor.setPlace(null);
      editor.setTool("select");
      editor.setSelected({
        scope: current.scope,
        ids: failed.map((o) => o.component),
      });
      editor.requestFit();
      const expected = failed
        .map((o) => o.name + " 期望 " + o.expected[row])
        .join("、");
      stores.notices.getState().setNotice("已重现反例 · " + expected);
      onClose({ ...fields, compare: true });
    } catch (e) {
      setError(message(e));
    } finally {
      setPending(undefined);
    }
  }
  function locate(id: string) {
    if (!active) return;
    const view = currentView(stores);
    if (
      view.doc?.id !== target.id ||
      view.doc.revision !== revision ||
      view.circuit?.name !== target.circuit
    )
      return;
    onClose({ ...fields, compare: true });
    actions.navigation.focusObject(view, target.circuit, id);
  }
  function editAgain() {
    change({});
    requestAnimationFrame(() => {
      if (table) {
        panel.current
          ?.querySelector<HTMLElement>(".logic-output button")
          ?.focus();
      } else input.current?.focus();
    });
  }
  function tableFromReview() {
    if (!review || applying) return;
    if (table) return editAgain();
    const { inputs } = review.draft;
    const columns = { ...fields.columns };
    for (const f of review.result.functions)
      columns[columnKey(inputs, f.name)] = f.column;
    change({
      mode: "table",
      inputs: inputs.join(" "),
      outputs: review.result.functions.map((f) => f.name).join(" "),
      columns,
    });
    requestAnimationFrame(() =>
      panel.current
        ?.querySelector<HTMLElement>(".logic-output button")
        ?.focus(),
    );
  }
  const grid = tableDraft(fields);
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
  const feedback =
    !active && !applying ? "电路已改变，请关闭后重新打开。" : error;
  return (
    <DialogFrame
      className="logic-dialog"
      title={
        <>
          {comparing ? "核对已有逻辑" : "生成组合逻辑"}{" "}
          <span className="logic-circuit">{target.circuit}</span>
        </>
      }
      maxWidth="1100px"
      onClose={() => onClose(fields)}
      closeDisabled={applying}
      onKeyDown={(e) => {
        if (
          e.key === "Enter" &&
          (e.ctrlKey || e.metaKey) &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          if (!checked) void preview();
        }
      }}
      footer={
        <>
          <div className="logic-footer-note">
            {feedback ? (
              <span role="alert">{feedback}</span>
            ) : comparing ? (
              <span>仅核对当前页。重现只改变仿真输入。</span>
            ) : review ? (
              <span>
                {review.result.autoSave
                  ? "应用后自动写回项目文件"
                  : desktop()
                    ? "应用后需保存或另存为"
                    : "应用后可下载副本"}{" "}
                · 可一次撤销
              </span>
            ) : (
              <span>预览不会修改电路或文件</span>
            )}
          </div>
          <Button
            color="gray"
            variant="soft"
            onClick={() => onClose(fields)}
            disabled={applying}
          >
            {comparing ? "关闭" : "取消"}
          </Button>
          {checked ? (
            <Button
              ref={editButton}
              color="gray"
              variant="soft"
              disabled={applying}
              onClick={editAgain}
            >
              返回修改
            </Button>
          ) : (
            <Button
              onClick={() => void preview()}
              disabled={!active || !!pending || !open}
              {...tip(
                comparing ? "按输入逐行核对已有电路" : "生成并逐行核对",
                bindingLabel("Mod+Enter"),
              )}
            >
              {pending ? (
                <>
                  <LoaderCircle className="logic-spinner" />
                  正在验证…
                </>
              ) : comparing ? (
                "开始核对"
              ) : (
                "预览并验证"
              )}
            </Button>
          )}
          {!comparing && (
            <Button
              onClick={() => void apply()}
              disabled={!active || !!pending || !review}
            >
              {applying ? "正在应用…" : "应用到电路"}
              <ArrowRight />
            </Button>
          )}
        </>
      }
    >
      <DialogBody className="logic-body">
        {!sheet ? (
          <div role="status" className="logic-wait">
            {error ? "当前电路暂不支持逻辑生成或核对" : "正在读取引脚和连接…"}
          </div>
        ) : (
          <>
            <section className="logic-settings" aria-label="生成规格">
              {(!!sheet.connected.length || !!sheet.comparable.length) && (
                <div className="logic-row">
                  {comparing ? (
                    <span className="logic-note">
                      填写期望结果，查找不符的输入
                    </span>
                  ) : sheet.connected.length ? (
                    <div className="logic-protected">
                      <LockKeyhole size={15} />
                      保留 {sheet.connected.join("、")}
                    </div>
                  ) : (
                    <span className="logic-note">补接未连接的输出</span>
                  )}
                  {generatingAvailable && !!sheet.comparable.length && (
                    <Button
                      variant="ghost"
                      disabled={applying}
                      onClick={() => {
                        change({ compare: !comparing });
                        requestAnimationFrame(() =>
                          (input.current ?? inputNames.current)?.focus(),
                        );
                      }}
                    >
                      {comparing ? "返回生成" : "核对已有"}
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
              {open ? (
                <>
                  <div className="logic-row">
                    <SegmentedControl.Root
                      aria-label="输入方式"
                      value={fields.mode}
                      disabled={applying}
                      onValueChange={(mode) => {
                        if (mode === "table" && review)
                          return tableFromReview();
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
                      <Menu
                        label="生成选项"
                        title="设置门类型和输入数"
                        disabled={applying}
                        trigger={
                          <>
                            <SlidersHorizontal size={15} />
                            {fields.nandOnly
                              ? fields.twoInputOnly
                                ? "二输入与非门"
                                : "仅与非门"
                              : fields.twoInputOnly
                                ? "二输入门"
                                : "标准门"}
                          </>
                        }
                      >
                        <MenuCheckboxItem
                          checked={fields.nandOnly}
                          onCheckedChange={(value) =>
                            change({ nandOnly: value })
                          }
                        >
                          只用与非门 (NAND)
                        </MenuCheckboxItem>
                        <MenuCheckboxItem
                          checked={fields.twoInputOnly}
                          onCheckedChange={(value) =>
                            change({ twoInputOnly: value })
                          }
                        >
                          多输入逻辑只用二输入门
                        </MenuCheckboxItem>
                        <MenuSeparator />
                        <MenuItem
                          disabled={
                            defaults.twoInputOnly === fields.twoInputOnly &&
                            defaults.nandOnly === fields.nandOnly
                          }
                          onSelect={() => remember(fields)}
                        >
                          将当前门设置为默认
                        </MenuItem>
                        <MenuItem
                          disabled={
                            !fields.nandOnly &&
                            !fields.twoInputOnly &&
                            !defaults.twoInputOnly &&
                            !defaults.nandOnly
                          }
                          onSelect={() => {
                            change(standardGates);
                            remember(standardGates);
                          }}
                        >
                          恢复标准门并清除默认设置
                        </MenuItem>
                      </Menu>
                    )}
                  </div>
                  {table ? (
                    <>
                      <label className="logic-group">
                        输入顺序
                        <TextField.Root
                          ref={inputNames}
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
                          value={fields.outputs}
                          maxLength={320}
                          readOnly={applying}
                          placeholder="S C"
                          onChange={(e) => change({ outputs: e.target.value })}
                        />
                      </label>
                      <span className="logic-note">
                        名称用空格分开。改变输入顺序后，需重新填写真值。
                      </span>
                    </>
                  ) : (
                    <>
                      <label className="logic-group">
                        {comparing ? "期望逻辑，每行一个输出" : "每行一个输出"}
                        <TextArea
                          ref={input}
                          aria-label="逻辑表达式"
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
                      </label>
                      <div className="logic-chips">
                        {["& 与", "| 或", "^ 异或", "! 非"].map((label) => (
                          <Button
                            key={label}
                            variant="ghost"
                            color="gray"
                            disabled={applying}
                            onClick={() =>
                              insert(
                                label[0] === "!" ? "!" : " " + label[0] + " ",
                              )
                            }
                          >
                            {label}
                          </Button>
                        ))}
                      </div>
                    </>
                  )}
                  {sheet.blank ? (
                    <span className="logic-note">
                      空白电路将按名称新建输入和输出引脚。支持 10
                      个单比特输入、8 个输出。
                    </span>
                  ) : (
                    <>
                      {comparing
                        ? chips("要核对的输出", sheet.comparable, true)
                        : chips("可补接的输出", sheet.outputs, true)}
                      {chips("已有信号", sheet.signals)}
                      {chips("输入引脚", sheet.inputs)}
                    </>
                  )}
                </>
              ) : (
                <div>
                  没有空输出。请先在画布上放置并命名一个未接线的输出引脚。
                </div>
              )}
              {review && (
                <div className="logic-group">
                  <span className="logic-note">综合表达式</span>
                  {review.result.functions.map((f) => (
                    <code key={f.name}>
                      {f.name} = {f.expression}
                    </code>
                  ))}
                </div>
              )}
            </section>
            <section ref={panel} className="logic-panel" aria-label="电路预览">
              {comparison ? (
                <LogicComparePanel
                  inputs={comparison.inputs}
                  comparison={comparison.result}
                  locate={active && !pending ? locate : undefined}
                  replay={active && !pending ? replay : undefined}
                  replayHint={replayHint}
                  playing={pending === "replay"}
                />
              ) : review ? (
                <LogicPreviewPanel
                  draft={review.draft}
                  preview={review.result}
                  editTable={tableFromReview}
                  applying={applying}
                  table={table}
                />
              ) : table ? (
                <LogicTable
                  draft={grid}
                  onError={setError}
                  onChange={(name, value) =>
                    change({
                      columns: {
                        ...fields.columns,
                        [columnKey(grid.inputs, name)]: value,
                      },
                    })
                  }
                />
              ) : picture ? (
                <>
                  <div className="logic-row">
                    <strong>当前电路</strong>
                    <span className="logic-note">静态图</span>
                  </div>
                  <LogicPicture image={picture} />
                </>
              ) : (
                <div className="logic-wait">
                  <CircuitBoard size={36} aria-hidden />
                  {sheet.blank ? (
                    <>
                      <strong>从表达式生成门和导线</strong>
                      <span>预览时会验证每组输入，应用后可继续编辑。</span>
                      {!fields.text.trim() && (
                        <Button
                          variant="soft"
                          onClick={() => {
                            change({ text: halfAdder });
                            input.current?.focus();
                          }}
                        >
                          填入半加器示例
                        </Button>
                      )}
                    </>
                  ) : pictureFailed ? (
                    "未能读取原图，可通过预览重试。"
                  ) : (
                    "正在读取原图…"
                  )}
                </div>
              )}
            </section>
          </>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
