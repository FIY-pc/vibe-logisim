import { recordDrawing } from "./origin";
import { activePage } from "./circuitPages";
import { isDisplay } from "../display/device";
import { preparePictureEdit } from "../peripherals/binding";
import { flushSync } from "react-dom";
import type { EditResult } from "../generated/EditResult";
import { pastedWires } from "./geometry";
import { keepSymbols } from "./symbols";
import { selectedOutputs } from "./logicEntry";
import { catalogGroup } from "./palette";
import { modalSelector, returnFocusTo } from "../shared/Dialog";
import { command } from "../shared/transport";
import { HostError } from "../shared/host-error";
import type {
  CatalogTool,
  Document,
  Edit,
  Tool,
  XmlNode,
} from "../shared/types";
import type { SourceDraft, LogicTarget } from "./store";
import type { Stores } from "../app/createWorkbench";
import { reaction } from "../app/reaction";
import { mouseIndex } from "../peripherals/mouse";
import { currentView, type View } from "../app/view";

/** Editing the shown circuit: edits, history, selection, placement and the XML source. */
export function createEditorActions(stores: Stores) {
  const { documents, editor, notices, shell } = stores;
  const busy = <T>(action: () => Promise<T>) => shell.getState().busy(action);
  const onError = (error: unknown) => notices.getState().onError(error);

  const commitDrawing = (
    doc: Document,
    revision: string,
    circuit: string,
    change: Edit,
  ) =>
    busy(async () => {
      if (doc.revision === revision) {
        const prepared = preparePictureEdit(doc, change);
        if (prepared) await prepared;
      }
      const result = await command<EditResult>({
        op: "edit",
        id: doc.id,
        revision,
        circuit,
        edit: change,
      });
      recordDrawing(result, change);
      return result;
    });

  const edit = async (
    { doc, circuit, scope }: View,
    change: Edit,
    committed?: (revision: string) => void,
  ) => {
    if (!doc || !circuit) return;
    const { navigation } = editor.getState();
    const originSelection = editor.getState().selected;
    const originNavigation = navigation.current;
    const result = await commitDrawing(doc, doc.revision, circuit.name, change);
    committed?.(result.revision);
    const beforeNotice = notices.getState().notice;
    documents
      .getState()
      .applyChange(result.change, { circuit: circuit.name, edit: change });
    const next = documents.getState().docs.find((item) => item.id === doc.id);
    const destination = `${doc.id}:${result.revision}:${circuit.name}`;
    // On a quick drag the preview dots can disappear before they are
    // noticed. Report what the committed gesture could not reconnect.
    if (
      change.kind === "move" &&
      result.unconnected.length &&
      currentView(stores).scope === destination &&
      notices.getState().notice === beforeNotice
    ) {
      const { bindings, labels } = stores.settings.getState();
      const undo = bindings.undo ? `${labels.undo} 撤销移动` : "可撤销移动";
      const [{ x, y }] = result.unconnected;
      const n = result.unconnected.length;
      const location = n === 1 ? `(${x}, ${y})` : `(${x}, ${y}) 等 ${n} 处`;
      notices
        .getState()
        .setNotice(
          `已移动，原位置 ${location} 未能接回 · ${undo}`,
          destination,
        );
    }
    const selected = editor.getState().selected;
    if (
      navigation.current !== originNavigation ||
      next?.revision !== result.revision ||
      next.path !== doc.path ||
      currentView(stores).scope !== destination
    )
      return;
    const sheet = next.circuits.find((item) => item.name === circuit.name);
    if (!sheet) return;
    // Attribute changes preserve object ids. Carry the selection the user
    // has now, including one made while the previous field was committing.
    if (
      change.kind === "attributes" ||
      (change.kind === "batch" &&
        change.edits.every((edit) => edit.kind === "attributes"))
    ) {
      if (selected.scope !== scope || !selected.ids.length) return;
      const available = new Set(
        [...sheet.components, ...sheet.wires].map((item) => item.id),
      );
      if (selected.ids.every((id) => available.has(id)))
        editor
          .getState()
          .setSelected({ scope: destination, ids: selected.ids });
      return;
    }
    // Moves and pastes return new ids, which belong to the original gesture.
    if (
      selected !== originSelection ||
      (change.kind !== "batch" && selected.scope !== scope)
    )
      return;
    const kept: string[] = [];
    if (change.kind === "move" || change.kind === "batch") {
      const { components, wires } = result.selection;
      kept.push(
        ...components,
        ...(change.kind === "batch"
          ? pastedWires(sheet, change.edits, wires)
          : wires),
      );
    }
    if (kept.length) {
      select(currentView(stores), kept);
    }
  };

  const openLogic = (view: View, intent?: LogicTarget["intent"]) => {
    const { doc, circuit, scope } = view;
    if (shell.getState().pending) {
      notices
        .getState()
        .setNotice("正在处理文件或电路，请完成后再打开组合逻辑。");
      return;
    }
    const active = currentView(stores);
    if (
      !doc ||
      !circuit ||
      active.scope !== scope ||
      active.doc?.path !== doc.path
    )
      return;
    const { selected } = editor.getState();
    editor.getState().setLogicTarget({
      id: doc.id,
      revision: doc.revision,
      circuit: circuit.name,
      path: doc.path,
      opening: documents.getState().opening(doc.id),
      outputs:
        selected.scope === scope
          ? selectedOutputs(doc, circuit, selected.ids)
          : [],
      intent,
    });
  };

  /** Commits a component or wire placement. Mark the accepted revision
   * before updating the store so a continuation drag knows its origin. */
  const placeDrawing = async (
    doc: Document,
    circuit: string,
    revision: string,
    change: Edit,
    beforeApply: (revision: string) => void,
    single = false,
  ) => {
    const { selected, navigation } = editor.getState();
    const origin = navigation.current;
    const result = await commitDrawing(doc, revision, circuit, change);
    beforeApply(result.revision);
    documents.getState().applyChange(result.change, { circuit, edit: change });
    const view = currentView(stores);
    const current = editor.getState();
    if (
      single &&
      !current.place &&
      current.selected === selected &&
      current.tool === "select" &&
      navigation.current === origin &&
      view.doc?.id === doc.id &&
      view.doc.revision === result.revision &&
      view.circuit?.name === circuit &&
      result.selection.components.length
    )
      select(view, result.selection.components);
    return result;
  };

  // Ctrl+Z may arrive after the user sees a change but before its host
  // acknowledgement. Follow the accepted revision of this opening, never a
  // fresh revision obtained from an unrelated edit or a reopened document.
  const pending = new Map<
    symbol,
    {
      owner?: object;
      done: Promise<string | undefined>;
    }
  >();
  const inOrder = (
    doc: Document,
    apply: (current: Document) => Promise<string>,
    owner?: object,
  ) => {
    const opening = documents.getState().opening(doc.id);
    if (!opening) return;
    const previous = pending.get(opening);
    const run = async () => {
      const revision = previous ? await previous.done : doc.revision;
      if (!revision) return;
      const state = documents.getState();
      if (state.opening(doc.id) !== opening) return;
      const current = state.docs.find((item) => item.id === doc.id);
      if (
        current?.revision !== revision ||
        current.path !== doc.path ||
        (owner && previous?.owner !== owner && revision !== doc.revision)
      )
        throw new Error("电路已改变，请检查后重试。");
      return apply(current);
    };
    const done = run().catch((error) => {
      onError(error);
      return undefined;
    });
    pending.set(opening, { owner, done });
    return done.finally(() => {
      if (pending.get(opening)?.done === done) pending.delete(opening);
    });
  };

  const history = ({ doc }: View, op: "undo" | "redo") => {
    if (!doc) return;
    void inOrder(doc, async (current) => {
      const { id, revision } = current;
      if (!(op === "undo" ? current.canUndo : current.canRedo)) return revision;
      const result = await busy(() =>
        command<EditResult>({ op, id, revision }),
      );
      documents.getState().applyChange(result.change);
      return result.revision;
    });
  };

  /** Selects objects of the view's circuit. */
  const select = ({ scope, doc, circuit }: View, ids: string[]) =>
    editor.getState().setSelected({
      scope,
      ids:
        doc && circuit && ids.length
          ? mouseIndex(doc, circuit.components).compact(ids)
          : ids,
    });

  /** The parts browser takes focus only on an explicit request. */
  const browse = (parts: boolean) => {
    // The very next key may be a tool shortcut. Reveal and focus the field
    // before another key can reach the canvas, including across drawer mode.
    flushSync(() => {
      if (parts) {
        shell.getState().setResourceTab("components");
        shell.getState().revealFiles();
      } else shell.getState().revealNavigator();
    });
    const { searchInput, circuitSearchInput } = editor.getState();
    const field = (parts ? searchInput : circuitSearchInput).current;
    field?.focus();
    field?.select();
  };
  // Choosing a tool commits the next gesture to this view. In particular,
  // Space must pan instead of activating the button that launched the tool.
  const focusCanvas = () => {
    const canvas = editor.getState().canvas;
    const { closeDrawers, drawer } = shell.getState();
    // A drag may have only one move. Both focus and elementFromPoint
    // must already see the uncovered canvas in that pointer event.
    if (drawer) flushSync(closeDrawers);
    const dialog = document.activeElement?.closest<HTMLElement>(modalSelector);
    if (dialog) returnFocusTo(dialog, canvas);
    else canvas.current?.focus({ preventScroll: true });
  };
  const openDisplay = (view: View, id: string, mode: "edit" | "inspect") => {
    const { doc, circuit } = view;
    const opening = doc && documents.getState().opening(doc.id);
    const state = editor.getState();
    if (
      !opening ||
      currentView(stores).scope !== view.scope ||
      !circuit?.components.some((c) => c.id === id && isDisplay(c))
    )
      return;
    state.setPlace(null);
    select(view, []);
    // A newly placed display may have changed the circuit bounds since
    // the last automatic fit. Return to the camera the user actually left.
    const { viewport } = activePage(state.pages);
    if (viewport.visible) viewport.current = viewport.visible;
    state.setDisplay({
      opening,
      viewport,
      id,
      mode,
    });
    shell.getState().closeDrawers();
  };
  const leaveDisplay = () => {
    const { display, pages, setDisplay } = editor.getState();
    if (display?.viewport === activePage(pages).viewport) setDisplay(null);
  };
  const chooseTool = (tool: Tool) => {
    leaveDisplay();
    editor.getState().setTool(tool);
    editor.getState().setPlace(null);
    focusCanvas();
  };
  const startPlacing = (view: View, tool: CatalogTool) => {
    leaveDisplay();
    editor.getState().setPlace(tool);
    select(view, []);
    editor.getState().setTool("select");
    focusCanvas();
  };

  /** Opens the XML source dialog. Only the latest read opens, and only in the
   * view it was requested from. */
  const readSource = async ({ doc, circuit, scope }: View) => {
    if (!doc || !circuit) return;
    const { navigation, sourceRequest } = editor.getState();
    const requested = sourceRequest.next();
    const origin = navigation.current;
    const stillCurrent = () =>
      requested === sourceRequest.current &&
      origin === navigation.current &&
      currentView(stores).scope === scope;
    try {
      const result = await command<{ xml: string }>({
        op: "source",
        id: doc.id,
        revision: doc.revision,
      });
      if (stillCurrent())
        editor.getState().setSource({
          xml: result.xml,
          original: result.xml,
          id: doc.id,
          name: doc.name,
          revision: doc.revision,
          circuit: circuit.name,
        });
    } catch (error) {
      if (stillCurrent()) onError(error);
    }
  };

  /** Replaces the document with the source dialog's draft; a failure stays in the dialog. */
  const applySource = (source: SourceDraft) =>
    void busy(() =>
      command<EditResult>({
        op: "edit",
        id: source.id,
        revision: source.revision,
        circuit: source.circuit,
        edit: { kind: "replace", xml: source.xml, title: "编辑源文件" },
      }),
    )
      .then((result) => documents.getState().applyChange(result.change))
      .then(() =>
        editor
          .getState()
          .setSource((current) => (current === source ? null : current)),
      )
      .catch((error) =>
        editor.getState().setSource((current) =>
          current === source
            ? {
                ...current,
                error: error instanceof Error ? error.message : String(error),
              }
            : current,
        ),
      );

  /** Drops the recorded pictures of documents that closed. Returns the stop. */
  const watchSymbols = () =>
    reaction(
      [documents],
      () => [documents.getState().docs],
      ([docs]) => keepSymbols(docs.map((doc) => doc.id)),
    );

  // Many editor updates happen without touching a document. Recompute the
  // subcircuit dependencies only when a new snapshot arrives.
  let lastCatalogDoc: Document | null = null;
  let dependencies = "";
  /** Loads the component catalog of each shown circuit. Returns the stop. */
  const watchCatalog = () =>
    reaction(
      [documents, editor],
      () => {
        const { doc, circuit } = currentView(stores);
        if (doc !== lastCatalogDoc) {
          lastCatalogDoc = doc;
          dependencies = JSON.stringify(
            doc?.circuits.map((c) => [
              c.name,
              c.components
                .filter((part) => !part.library)
                .map((part) => part.name),
            ]),
          );
        }
        return [doc?.id, doc?.paletteIdentity, circuit?.name, dependencies];
      },
      () => {
        const { doc, circuit } = currentView(stores);
        editor.getState().setCatalog([]);
        if (!doc || !circuit) return;
        let live = true;
        let waiting = () => {};
        const load = (revision: string) =>
          command<XmlNode>({
            op: "catalog",
            id: doc.id,
            revision,
            circuit: circuit.name,
          }).catch((e) => {
            if (!live || HostError.from(e).code !== "STALE_REVISION") throw e;
            // The document moved on while asking (an AI edit, a reload from
            // disk): ask again once this window has the newer revision.
            return new Promise<XmlNode>((resolve, reject) => {
              const next = () => {
                const current = currentView(stores).doc;
                if (current?.id !== doc.id || current.revision === revision)
                  return false;
                waiting();
                load(current.revision).then(resolve, reject);
                return true;
              };
              if (!next()) waiting = documents.subscribe(next);
            });
          });
        load(doc.revision)
          .then((root) => {
            if (live)
              editor
                .getState()
                .setCatalog(
                  root.children
                    .filter((n) => n.tag === "group")
                    .map((group) => catalogGroup(doc, group)),
                );
          })
          .catch((e) => {
            if (live) onError(e);
          });
        return () => {
          live = false;
          waiting();
        };
      },
    );

  return {
    edit,
    openLogic,
    openDisplay,
    placeDrawing,
    inOrder,
    history,
    select,
    chooseTool,
    focusCanvas,
    startPlacing,
    browseParts: () => browse(true),
    browseCircuits: () => browse(false),
    readSource,
    applySource,
    watchCatalog,
    watchSymbols,
  };
}
export type EditorActions = ReturnType<typeof createEditorActions>;
