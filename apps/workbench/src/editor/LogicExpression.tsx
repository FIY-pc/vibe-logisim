import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, placeholder } from "@codemirror/view";
import {
  history,
  historyKeymap,
  standardKeymap,
  isolateHistory,
} from "@codemirror/commands";
import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
  type RefObject,
} from "react";
import { codeTheme } from "../shared/codeEditorTheme";

export interface ExpressionHandle {
  focus: () => void;
  select: (start: number, end: number) => void;
  replace: (start: number, end: number, insert: string, caret?: number) => void;
}

export interface ExpressionSession {
  state?: EditorState;
}

interface Props {
  ref: Ref<ExpressionHandle>;
  session: RefObject<ExpressionSession>;
  initial: string;
  hint: string;
  error: string;
  onChange: (text: string) => void;
  onOverflow: () => void;
  onSelection: (range: { from: number; to: number }) => void;
}

const destinationHint = new Compartment();

function initialState(initial: string, hint: string) {
  const line = initial.match(/^[^=＝\n]+[=＝][ \t]*$/m);
  const anchor = line ? (line.index ?? 0) + line[0].length : initial.length;
  return EditorState.create({
    doc: initial,
    selection: { anchor },
    extensions: [
      codeTheme,
      EditorView.lineWrapping,
      lineNumbers(),
      history(),
      // Keep Mod-Enter for preview in the containing dialog.
      keymap.of([...historyKeymap, ...standardKeymap]),
      destinationHint.of(placeholder(hint)),
      EditorView.contentAttributes.of({
        "aria-label": "逻辑表达式",
        "aria-multiline": "true",
        spellcheck: "false",
        tabindex: "0",
      }),
    ],
  });
}

/** Keep one undo stack per open dialog across review and table mode.
 * It is never stored with the requirement or the circuit. */
export default function LogicExpression(props: Props) {
  const mount = useRef<HTMLDivElement>(null);
  const live = useRef<EditorView | null>(null);
  const callbacks = useRef(props);
  const { session, ref, error } = props;
  useLayoutEffect(() => {
    callbacks.current = props;
  });
  useLayoutEffect(() => {
    const { initial, hint } = callbacks.current;
    const cached = session.current.state;
    const state =
      cached?.sliceDoc() === initial
        ? cached.update({
            effects: destinationHint.reconfigure(placeholder(hint)),
          }).state
        : initialState(initial, hint);
    const view = new EditorView({
      state,
      parent: mount.current!,
      dispatchTransactions(transactions, editor) {
        const changes = transactions.some((t) => t.docChanged);
        if (
          changes &&
          transactions[transactions.length - 1].newDoc.length > 8192
        ) {
          callbacks.current.onOverflow();
          return;
        }
        editor.update(transactions);
        if (changes) callbacks.current.onChange(editor.state.sliceDoc());
        if (changes || transactions.some((t) => t.selection)) {
          const { from, to } = editor.state.selection.main;
          callbacks.current.onSelection({ from, to });
        }
      },
    });
    live.current = view;
    view.focus();
    const { from, to } = state.selection.main;
    callbacks.current.onSelection({ from, to });
    view.dispatch({ scrollIntoView: true });
    return () => {
      session.current.state = view.state;
      live.current = null;
      view.destroy();
    };
  }, [session]);
  useLayoutEffect(() => {
    const field = live.current!.contentDOM;
    field.setAttribute("aria-invalid", String(!!error));
    if (error) field.setAttribute("aria-describedby", "logic-expression-error");
    else field.removeAttribute("aria-describedby");
  }, [error]);
  useImperativeHandle(
    ref,
    () => ({
      focus() {
        live.current?.focus();
      },
      select(start, end) {
        const view = live.current!;
        view.focus();
        view.dispatch({
          selection: { anchor: start, head: end },
          effects: EditorView.scrollIntoView(start, { y: "center" }),
        });
        mount.current?.parentElement?.scrollIntoView?.({ block: "nearest" });
      },
      replace(start, end, insert, caret) {
        const view = live.current!;
        view.focus();
        view.dispatch({
          changes: { from: start, to: end, insert },
          selection: { anchor: caret ?? start + insert.length },
          annotations: isolateHistory.of("full"),
          scrollIntoView: true,
        });
      },
    }),
    [],
  );
  return <div className="logic-expression code-editor" ref={mount} />;
}
