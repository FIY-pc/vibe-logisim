import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ArrowRight, LoaderCircle, PanelRightClose } from "lucide-react";
import { useEditor, useSettings, useSimulation, useView } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { currentView } from "../app/view";
import { live, ofView, resolvedView } from "../simulation/store";
import { Button } from "../design/ui";
import type { EditResult } from "../generated/EditResult";
import type { LogicComparison } from "../generated/LogicComparison";
import type { LogicDraft } from "../generated/LogicDraft";
import type { LogicPreview } from "../generated/LogicPreview";
import type { LogicRead } from "../generated/LogicRead";
import { standardGates } from "../shared/settings";
import {
  initialRequirement,
  availablePageName,
  blankPage,
  independentPage,
  type SavedRequirement,
} from "./logicEntry";
import { diagnosticSelection, type LogicSelection } from "./logicDiagnostics";
import type { ExpressionHandle, ExpressionSession } from "./LogicExpression";
import { LogicSpecification } from "./LogicSpecification";
import { DialogBody, DialogFrame } from "../shared/Dialog";
import { command, desktop } from "../shared/transport";
import { bindingLabel } from "../shared/shortcuts";
import { tip } from "../shared/Tooltips";
import { suggestedPinNames } from "./logicPinNames";
import { LogicPicture } from "./LogicPicture";
import { LogicPreviewPanel } from "./LogicPreviewPanel";
import { LogicComparePanel } from "./LogicComparePanel";
import { LogicTable } from "./LogicTable";
import { LogicTableImport, locateTableLine } from "./LogicTableImport";
import { useTableDrop } from "./useTableDrop";
import { LogicTableDropStatus } from "./LogicTableDropStatus";
import { useTableEditor } from "./useTableEditor";
import { tableDiffers, tableValues } from "./logicTableDraft";
import { sourceRow } from "./logicTableText";
import { useTableCursor } from "./useTableCursor";
import {
  emptyLogic,
  expressionDraft,
  hasTableDraft,
  tableDraft,
  type LogicFields,
} from "./logicDraft";
import type { LogicTarget } from "./store";

type Review = {
  draft: LogicDraft;
  result: LogicPreview;
  origin?: { x: number; y: number; shownAt: number };
};
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function LogicDialogRegion() {
  const target = useEditor((s) => s.logicTarget);
  const { stores } = useWorkbench();
  // A requirement may survive a repair, never a close and reopen. Preview
  // ids and host receipts do not leave the dialog.
  const recent = useRef<SavedRequirement[]>([]);
  useEffect(
    () =>
      stores.documents.subscribe((state, previous) => {
        if (state.docs !== previous.docs)
          recent.current = recent.current.filter(
            ({ target }) => target.opening === state.opening(target.id),
          );
      }),
    [stores],
  );
  if (!target) return null;
  const remember = (
    fields: LogicFields,
    appliedRevision?: string,
    destination?: string,
  ) => {
    if (
      (!fields.text.trim() && !hasTableDraft(fields)) ||
      (target.opening &&
        target.opening !== stores.documents.getState().opening(target.id))
    )
      return;
    recent.current = [
      // Undo returns to the source revision. Reopening the generated page
      // for verification should also recover the original requirement.
      ...(destination
        ? [
            {
              target: { ...target, circuit: destination },
              fields,
              appliedRevision,
            },
            { target, fields },
          ]
        : [{ target, fields, appliedRevision }]),
      ...recent.current.filter((item) => item.fields !== fields),
    ].slice(0, 24);
  };
  return (
    <LogicDialog
      key={target.intent ?? "auto"}
      target={target}
      recent={recent.current}
      onClose={(fields, appliedRevision, destination) => {
        remember(fields, appliedRevision, destination);
        stores.editor.getState().setLogicTarget(null);
      }}
    />
  );
}

function LogicDialog({
  target,
  recent,
  onClose,
}: {
  target: LogicTarget;
  recent: SavedRequirement[];
  onClose: (
    fields: LogicFields,
    appliedRevision?: string,
    destination?: string,
  ) => void;
}) {
  const { stores, actions } = useWorkbench();
  const gates = useSettings((s) => s.gates);
  const view = useView();
  const { doc, circuit } = view;
  const replayHint = useSimulation((state) => {
    if (view.instance.length) return "此实例的输入由上层电路提供";
    if (!resolvedView(view, state.run))
      return "此电路有多个实例，无法直接设置输入";
    if (!state.run) return "";
    if (!ofView(state, view) || state.run.documentPath !== doc?.path)
      return "请先停止其他仿真";
    const frame = live(state, view)?.frame;
    if (!frame) return "等待当前电路的仿真画面";
    if (frame.clock.running) return "请先暂停时钟";
    if (!frame.clock.automatic) return "请先开启自动传播";
    return "";
  });
  const { id, revision, path } = target;
  const [pinNames] = useState(() =>
    doc && circuit ? suggestedPinNames(doc, circuit) : undefined,
  );
  const base = { id, revision, circuit: target.circuit, pin_names: pinNames };
  const active =
    doc?.id === id &&
    (!target.opening ||
      stores.documents.getState().opening(id) === target.opening) &&
    doc.revision === revision &&
    circuit?.name === target.circuit &&
    path === doc.path;
  const [sheet, setSheet] = useState<LogicRead>();
  const [showOriginal, setShowOriginal] = useState(false);
  const nameField = useRef<HTMLInputElement>(null);
  const [picture, setPicture] = useState("");
  const [pictureFailed, setPictureFailed] = useState(false);
  const [fields, setFields] = useState<LogicFields>({
    ...emptyLogic,
    ...gates,
    compare: target.intent === "compare",
  });
  const [review, setReview] = useState<Review>();
  const [previewTab, setPreviewTab] = useState("after");
  const [comparison, setComparison] = useState<{
    inputs: string[];
    result: LogicComparison;
  }>();
  const checked = !!review || !!comparison;
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<LogicSelection>();
  const [pasteError, setPasteError] = useState("");
  const [pending, setPending] = useState<"preview" | "apply" | "replay">();
  const applying = pending === "apply" || pending === "replay";
  const input = useRef<ExpressionHandle>(null);
  const expressionSession = useRef<ExpressionSession>({});
  const [oversize, setOversize] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const sequence = useRef(0);
  const table = fields.mode === "table";
  const hasTable = hasTableDraft(fields);
  const tableEditor = useTableEditor(fields, sheet, change);
  const { grid, headerIssue } = tableEditor;
  const issueLine = tableEditor.pending?.result?.line;
  const blocked = table ? !!pasteError : oversize;
  const comparing = !!fields.compare;
  const open = comparing ? !!sheet?.comparable.length : !!sheet;
  const independent = !!fields.newPage;
  const newCircuit = independent ? fields.pageName?.trim() : undefined;
  const originalVisible = !independent && showOriginal;
  const inputNames = useRef<HTMLInputElement>(null);
  const outputNames = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const cursor = useTableCursor(tableEditor.visible);
  const drop = useTableDrop(
    area,
    table && !!sheet && active && open && !checked && !pending,
    fields,
    (text) => {
      setPasteError("");
      cursor.reset();
      if (tableEditor.update({ text })) cursor.go(0, 0);
      else area.current?.focus();
      area.current?.scrollTo(0, 0);
    },
  );
  useEffect(() => {
    if (sheet && table && !checked) {
      if (tableEditor.pending || !grid.outputs.length) area.current?.focus();
      else inputNames.current?.focus();
    }
  }, [sheet, table, independent]);
  useEffect(() => {
    const control = area.current;
    if (
      !control ||
      !table ||
      tableEditor.pending ||
      !panel.current?.contains(document.activeElement) ||
      control.scrollHeight <= control.clientHeight
    )
      return;
    // When editing a long sorted table, reveal the source row without
    // moving text selection or taking keyboard focus away from the cell.
    const line = sourceRow(
      tableEditor.source.text,
      grid.inputs.length,
      cursor.row,
      !!tableEditor.source.header,
    );
    if (line < 0) return;
    const height = parseFloat(getComputedStyle(control).lineHeight);
    const top = line * height;
    if (
      top < control.scrollTop ||
      top + height * 2 > control.scrollTop + control.clientHeight
    )
      control.scrollTop = top - control.clientHeight / 2;
  }, [table, tableEditor.source.text, cursor.row, tableEditor.pending]);
  useEffect(() => {
    if (!selection || !active) return;
    const { field, start, end } = selection;
    if (field === "text") return input.current?.select(start, end);
    const control = (field === "inputs" ? inputNames : outputNames).current;
    control?.focus();
    control?.setSelectionRange(start, end);
  }, [selection, active]);
  useEffect(() => {
    if (!checked) return;
    editButton.current?.focus({ preventScroll: true });
    if (panel.current) panel.current.scrollTop = 0;
  }, [checked]);
  useEffect(() => {
    let disposed = false;
    const selected = !target.intent ? target.outputs : undefined;
    function begin(info: LogicRead) {
      if (disposed) return;
      const unavailable = selected?.find(
        (name) => !info.comparable.includes(name),
      );
      if (unavailable) {
        setError(`请检查输出「${unavailable}」的名称和位宽。`);
        return;
      }
      const initial = initialRequirement(target, info, gates, recent);
      const newPage =
        !initial.compare && independentPage(target, info, initial.newPage);
      setShowOriginal(!newPage && !!pinNames);
      setFields({
        ...initial,
        newPage,
        pageName: initial.pageName ?? (doc ? availablePageName(doc) : ""),
      });
      setSheet(info);
    }
    void command<LogicRead>({ op: "logicRead", ...base })
      .then(begin)
      .catch((e) => {
        if (disposed) return;
        // A new page can be checked independently, but it cannot satisfy
        // a request to work on specific pins of the current circuit.
        if (target.intent === "compare" || selected?.length)
          setError(message(e));
        else begin({ ...blankPage, blank: false });
      });
    return () => {
      disposed = true;
      sequence.current++;
    };
  }, [target]);
  useEffect(() => {
    if (!sheet || !originalVisible || !active || picture || checked || table)
      return;
    let disposed = false;
    setPictureFailed(false);
    void command<{ image: string }>({
      op: "render",
      ...base,
    })
      .then((r) => {
        if (!disposed) setPicture(r.image);
      })
      .catch(() => {
        if (!disposed) setPictureFailed(true);
      });
    return () => {
      disposed = true;
    };
  }, [sheet, originalVisible, active, picture, checked, table, target]);
  function change(patch: Partial<LogicFields>) {
    if (applying) return;
    sequence.current++;
    setPending(undefined);
    setReview(undefined);
    setComparison(undefined);
    setSelection(undefined);
    setError("");
    if (patch.text !== undefined) setOversize(false);
    if (
      patch.columns ||
      patch.inputs !== undefined ||
      patch.outputs !== undefined
    )
      setPasteError("");
    setFields((old) => ({ ...old, ...patch }));
  }
  async function preview(click?: MouseEvent) {
    if (
      pending ||
      !active ||
      !open ||
      blocked ||
      tableEditor.pending ||
      drop.status
    )
      return;
    if (
      independent &&
      (!newCircuit || doc?.circuits.some((c) => c.name === newCircuit))
    ) {
      nameField.current?.focus();
      nameField.current?.select();
      setError(
        newCircuit ? "已有同名电路，请换一个名称。" : "请填写子电路名称。",
      );
      return;
    }
    if (headerIssue) {
      const { field, start, end } = headerIssue;
      const control = (field === "inputs" ? inputNames : outputNames).current;
      control?.focus();
      control?.setSelectionRange(start, end);
      return;
    }
    if (table) {
      if (!grid.outputs.length) {
        outputNames.current?.focus();
        setError("请填写至少一个输出名称。");
        return;
      }
      const column = grid.outputs.findIndex(
        (o) => !/[01]/.test(o.column ?? ""),
      );
      if (column !== -1) {
        cursor.go(0, column);
        setError(
          "输出「" + grid.outputs[column].name + "」至少要指定一行 0 或 1。",
        );
        return;
      }
    }
    const serial = ++sequence.current;
    setSelection(undefined);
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
        new_circuit: newCircuit,
        pin_names: independent ? undefined : pinNames,
        draft,
      });
      if (sequence.current !== serial) return;
      setPreviewTab("after");
      setReview({
        draft,
        result,
        origin: click?.detail
          ? { x: click.clientX, y: click.clientY, shownAt: performance.now() }
          : undefined,
      });
    } catch (e) {
      if (sequence.current === serial) {
        setSelection(diagnosticSelection(fields, e));
        setError(message(e));
      }
    } finally {
      if (sequence.current === serial) setPending(undefined);
    }
  }
  async function apply(event: MouseEvent) {
    if (!active || !review || pending || previewTab === "before") return;
    // WebKit can reset click.detail when preview and apply are different
    // targets. Ignore the second click at the same spot across that transition.
    const origin = review.origin;
    if (
      origin &&
      event.detail &&
      performance.now() - origin.shownAt < 500 &&
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 8
    )
      return;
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
          id,
          revision,
          circuit: target.circuit,
          preview_id: review.result.previewId,
        }),
      );
      stores.documents.getState().applyChange(result.change);
      const latest = currentView(stores);
      const warning =
        result.saveError || result.referenceWarning || result.historyWarning;
      if (warning) stores.notices.getState().setNotice(warning);
      if (
        latest.doc?.id === id &&
        latest.doc.revision === result.revision &&
        latest.circuit?.name === target.circuit
      ) {
        if (newCircuit) {
          actions.navigation.switchCircuit(latest, newCircuit);
          const shell = stores.shell.getState();
          if (!shell.narrow && shell.visible.rail) shell.revealNavigator();
        }
        const destination = currentView(stores);
        const editor = stores.editor.getState();
        editor.setPlace(null);
        editor.setTool("select");
        editor.setSelected({
          scope: destination.scope,
          ids: review.result.previousImage
            ? [...result.selection.components, ...result.selection.wires]
            : [],
        });
        editor.requestFit();
        if (!warning) {
          const { bindings, labels } = stores.settings.getState();
          const names = review.result.functions.map((f) => f.name);
          const joined = names.join("、");
          const generated =
            joined.length > 28 ? `${names.length} 个输出` : joined;
          const undo = bindings.undo
            ? `${labels.undo} 撤销本次生成`
            : "可一次撤销本次生成";
          const tryInputs =
            bindings.poke && review.result.check.inputPins.length
              ? ` · 按 ${labels.poke} 后点输入引脚试算`
              : "";
          stores.notices
            .getState()
            .setNotice(
              `已生成 ${generated} · ${undo}${tryInputs}`,
              destination.scope,
            );
        }
      }
      onClose(fields, result.revision, newCircuit);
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
    if (table) cursor.restore();
  }
  function keepDraft() {
    if (table) {
      setPasteError("");
      cursor.restore();
    } else {
      setOversize(false);
      input.current?.focus();
    }
  }
  function tableFromReview() {
    if (!review || applying) return;
    if (table) return editAgain();
    tableEditor.restore();
    const { inputs } = review.draft;
    const values = review.result.functions.map((item): [string, string] => [
      item.name,
      item.column,
    ]);
    tableEditor.commit({
      tableSource: undefined,
      inputs: inputs.join(" "),
      outputs: review.result.functions.map((f) => f.name).join(" "),
      columns: tableValues(fields, inputs, values),
    });
    cursor.go(0, 0);
  }
  const different =
    !!review &&
    !table &&
    hasTable &&
    tableDiffers(grid, review.draft.inputs, review.result.functions);
  const compact = !checked && !table && !originalVisible;
  const feedback =
    !active && !applying
      ? "电路已改变，请关闭后重新打开。"
      : blocked
        ? table
          ? "未粘贴，原表未变。" + pasteError
          : "超过 8,192 个字符，原表达式未变。请缩短后重试。"
        : selection && !table
          ? ""
          : error;
  if ((!sheet && feedback) || (sheet && !open))
    return (
      <DialogFrame
        className="logic-dialog"
        title={comparing ? "无法核对当前电路" : "无法使用所选输出"}
        maxWidth="480px"
        dismissOnOutside
        onClose={() => onClose(fields)}
        footer={<Button onClick={() => onClose(fields)}>返回电路</Button>}
      >
        <DialogBody>
          <div className="logic-read-error" role="alert">
            {feedback || "请先在画布上放置输出引脚，再填写期望结果。"}
          </div>
        </DialogBody>
      </DialogFrame>
    );
  return (
    <DialogFrame
      className="logic-dialog"
      title={
        <>
          {review
            ? "确认生成结果"
            : comparison
              ? "核对结果"
              : comparing
                ? "核对预期输出"
                : "生成组合逻辑"}{" "}
          {(!independent || review) && (
            <span className="logic-circuit">
              {independent ? "新建 " + newCircuit : target.circuit}
            </span>
          )}
        </>
      }
      maxWidth={
        comparison ? "640px" : review ? "1180px" : compact ? "680px" : "1100px"
      }
      onClose={() => onClose(fields)}
      closeDisabled={applying}
      onKeyDown={(e) => {
        if (checked && e.altKey && e.key === "ArrowLeft") {
          e.preventDefault();
          if (!applying) editAgain();
          return;
        }
        if (
          table &&
          !checked &&
          !tableEditor.pending &&
          !applying &&
          (e.metaKey || e.ctrlKey) &&
          !e.altKey &&
          !(e.target instanceof HTMLInputElement) &&
          !(e.target instanceof HTMLTextAreaElement) &&
          ["z", "y"].includes(e.key.toLowerCase())
        ) {
          e.preventDefault();
          if (e.shiftKey || e.key.toLowerCase() === "y") tableEditor.redo?.();
          else tableEditor.undo?.();
          return;
        }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          if (!checked) void preview();
        }
      }}
      footer={
        <>
          <div className="logic-footer-note">
            {drop.status ? (
              <LogicTableDropStatus drop={drop} />
            ) : feedback ? (
              <span role="alert">{feedback}</span>
            ) : tableEditor.pending ? (
              <span role="alert">
                {tableEditor.pending.result?.error ||
                  "文本已清空，右侧仍为原表。"}
              </span>
            ) : comparing ? (
              <span>仅核对当前页。重现只改变仿真输入。</span>
            ) : review && previewTab === "before" ? (
              <span>当前显示原图，请先返回生成图。</span>
            ) : review ? (
              <span>
                {!independent &&
                  pinNames &&
                  `将同时为 ${Object.keys(pinNames).length} 个引脚命名 · `}
                {review.result.autoSave
                  ? "将写回 " + doc?.name
                  : desktop()
                    ? "应用后需手动保存"
                    : "应用后可下载副本"}{" "}
                · 可一次撤销
              </span>
            ) : (
              <span>预览不改动电路或文件 · {bindingLabel("Mod+Enter")}</span>
            )}
          </div>
          {!drop.status && tableEditor.pending && (
            <>
              {!!issueLine && (
                <Button
                  variant="soft"
                  onClick={() => locateTableLine(area.current, issueLine)}
                >
                  定位原文
                </Button>
              )}
              <Button
                color="gray"
                variant="soft"
                onClick={() => {
                  tableEditor.restore();
                  area.current?.focus();
                }}
              >
                恢复文本
              </Button>
            </>
          )}
          {!review && !drop.status && !tableEditor.pending && (
            <Button
              color="gray"
              variant="soft"
              onClick={() => onClose(fields)}
              disabled={applying}
            >
              {comparing ? "关闭" : "取消"}
            </Button>
          )}
          {drop.status ? (
            <Button
              color="gray"
              variant="soft"
              onClick={() => {
                drop.clear();
                area.current?.focus();
              }}
            >
              {drop.status.sheets || drop.status.loading
                ? "取消导入"
                : "返回编辑"}
            </Button>
          ) : blocked ? (
            <Button onClick={keepDraft}>
              {table ? "沿用原表" : "沿用原式"}
            </Button>
          ) : checked ? (
            <Button
              ref={editButton}
              color="gray"
              variant="soft"
              disabled={applying}
              onClick={editAgain}
              {...tip("返回修改", "Alt+←")}
            >
              返回修改
            </Button>
          ) : (
            <Button
              onClick={(event) => void preview(event)}
              disabled={!active || !!pending || !open || !!tableEditor.pending}
              {...tip(
                headerIssue
                  ? "定位需要修改的名称"
                  : comparing
                    ? "逐行核对预期输出"
                    : "生成并逐行核对",
                bindingLabel("Mod+Enter"),
              )}
            >
              {pending ? (
                <>
                  <LoaderCircle className="logic-spinner" />
                  正在验证…
                </>
              ) : headerIssue ? (
                "定位名称"
              ) : comparing ? (
                "开始核对"
              ) : (
                "预览并验证"
              )}
            </Button>
          )}
          {review && (
            <Button
              key="apply"
              onClick={(event) => void apply(event)}
              disabled={!active || !!pending || previewTab === "before"}
            >
              {applying
                ? "正在应用…"
                : independent
                  ? review.result.autoSave
                    ? "新建并保存"
                    : "新建子电路"
                  : review.result.autoSave
                    ? "应用并保存"
                    : "应用到电路"}
              <ArrowRight />
            </Button>
          )}
        </>
      }
    >
      <DialogBody
        className={
          comparison
            ? "logic-body logic-compare"
            : review
              ? "logic-body logic-review"
              : compact
                ? "logic-body logic-compose" +
                  (sheet?.blank || independent ? " logic-empty" : "")
                : "logic-body"
        }
      >
        {!sheet ? (
          <div role="status" className="logic-wait">
            正在读取引脚和连接…
          </div>
        ) : (
          <>
            {!checked && (
              <LogicSpecification
                sheet={sheet}
                fields={tableEditor.display}
                tableEditor={
                  <LogicTableImport
                    area={area}
                    hovering={drop.hover}
                    source={tableEditor.source}
                    result={tableEditor.pending?.result}
                    width={
                      tableEditor.pending
                        ? (tableEditor.pending.result?.width ?? 0)
                        : grid.inputs.length + grid.outputs.length
                    }
                    placeholder={
                      grid.inputs.length || !tableEditor.visible.outputs.length
                        ? "粘贴输入列和输出列，可带表头"
                        : undefined
                    }
                    onReplace={cursor.reset}
                    update={(source, type) => {
                      setPasteError("");
                      tableEditor.update(source, type);
                    }}
                    invalid={!!tableEditor.pending}
                  />
                }
                input={input}
                session={expressionSession}
                showOriginal={originalVisible}
                toggleOriginal={() => setShowOriginal(!showOriginal)}
                onOverflow={() => {
                  change({});
                  setOversize(true);
                }}
                inputNames={inputNames}
                outputNames={outputNames}
                invalidHeader={
                  headerIssue ? headerIssue.field : selection?.field
                }
                expressionError={
                  selection?.field === "text" && active ? error : ""
                }
                applying={applying}
                comparing={comparing}
                change={tableEditor.edit}
                nameField={nameField}
                onError={(message) => {
                  setSelection(undefined);
                  setError(message);
                }}
              />
            )}
            {!compact && (
              <section
                ref={panel}
                className="logic-panel"
                aria-label={
                  comparison
                    ? "核对结果"
                    : table && !review
                      ? "真值表"
                      : "电路预览"
                }
              >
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
                    key={review.result.previewId}
                    target={target}
                    draft={review.draft}
                    preview={review.result}
                    view={previewTab}
                    setView={setPreviewTab}
                    editTable={tableFromReview}
                    different={different}
                    applying={applying}
                    table={table}
                  />
                ) : headerIssue ? (
                  <div className="logic-wait">
                    <strong role="alert">{headerIssue.message}</strong>
                    <span>修正名称后可继续填写。原表中的值仍按名称保留。</span>
                  </div>
                ) : table && !tableEditor.visible.outputs.length ? (
                  <div className="logic-wait">
                    <Button
                      variant="soft"
                      onClick={() => outputNames.current?.focus()}
                    >
                      填写输出名称
                    </Button>
                    {tableEditor.undo && (
                      <Button variant="ghost" onClick={tableEditor.undo}>
                        撤销表格修改
                      </Button>
                    )}
                    {tableEditor.redo && (
                      <Button variant="ghost" onClick={tableEditor.redo}>
                        重做表格修改
                      </Button>
                    )}
                  </div>
                ) : table ? (
                  <LogicTable
                    draft={tableEditor.visible}
                    cursor={cursor}
                    onError={(message) => {
                      change({});
                      setPasteError(message);
                    }}
                    undo={tableEditor.undo}
                    redo={tableEditor.redo}
                    frozen={!!tableEditor.pending}
                    onChange={tableEditor.pending ? undefined : tableEditor.put}
                  />
                ) : picture ? (
                  <>
                    <div className="logic-row">
                      <Button
                        variant="ghost"
                        color="gray"
                        onClick={() => setShowOriginal(false)}
                      >
                        <PanelRightClose aria-hidden />
                        收起原图
                      </Button>
                      <span className="logic-note">
                        {pinNames
                          ? "图中临时标注了未命名引脚"
                          : "静态示意图 · 引脚数字不表示仿真结果"}
                      </span>
                    </div>
                    <LogicPicture
                      image={picture}
                      alt={pinNames ? "带临时引脚名的电路" : undefined}
                    />
                  </>
                ) : (
                  <div role="status" className="logic-wait">
                    <Button
                      variant="ghost"
                      color="gray"
                      onClick={() => setShowOriginal(false)}
                    >
                      收起原图
                    </Button>
                    {pictureFailed ? (
                      <>未能读取原图。收起再展开可重试。</>
                    ) : (
                      "正在读取原图…"
                    )}
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </DialogBody>
    </DialogFrame>
  );
}
