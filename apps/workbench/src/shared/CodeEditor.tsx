import {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  Annotation,
  Compartment,
  EditorState,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { history, historyKeymap } from "@codemirror/commands";
import { MergeView } from "@codemirror/merge";
import { closeSearchPanel } from "@codemirror/search";
import { ChevronUp, ChevronDown } from "lucide-react";
import { Button, IconButton } from "../design/ui";
import { keepKeys } from "./layer";
import { lineEnding, reviewExtensions, xmlExtensions } from "./codeEditorTheme";

const externalValue = Annotation.define<boolean>();
export interface CodeEditorHandle {
  closeSearch: () => boolean;
}

// Radix handles Escape in capture phase, before CodeMirror's search keymap.
// Let the containing dialog delegate that key without eagerly loading CodeMirror.
function useSearchEscape(
  ref: Ref<CodeEditorHandle> | undefined,
  parent: { current: HTMLDivElement | null },
) {
  useImperativeHandle(
    ref,
    () => ({
      closeSearch() {
        const active = document.activeElement;
        if (!active || !parent.current?.contains(active)) return false;
        const editor = EditorView.findFromDOM(active as HTMLElement);
        return editor ? closeSearchPanel(editor) : false;
      },
    }),
    [parent],
  );
}
const editable = (readOnly: boolean) => [
  EditorState.readOnly.of(readOnly),
  EditorView.editable.of(!readOnly),
  EditorView.contentAttributes.of({ "aria-readonly": String(readOnly) }),
];

/** React owns the draft and apply boundary; CodeMirror owns input, selection and undo. */
export function XmlEditor({
  value,
  onChange,
  readOnly = false,
  autoFocus = false,
  label,
  ref,
}: {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  autoFocus?: boolean;
  label: string;
  ref?: Ref<CodeEditorHandle>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  useSearchEscape(ref, parent);
  const view = useRef<EditorView | null>(null);
  const initial = useRef({ value, readOnly, autoFocus, label }).current;
  const callback = useRef(onChange);
  const access = useRef(new Compartment()).current;
  useLayoutEffect(() => {
    callback.current = onChange;
  });
  useLayoutEffect(() => {
    const editor = new EditorView({
      parent: parent.current!,
      doc: initial.value,
      extensions: [
        xmlExtensions(initial.label),
        lineEnding(initial.value),
        history(),
        keymap.of(historyKeymap),
        access.of(editable(initial.readOnly)),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.some((tr) => tr.annotation(externalValue))
          )
            callback.current(update.state.sliceDoc());
        }),
      ],
    });
    view.current = editor;
    if (initial.autoFocus) editor.focus();
    return () => {
      view.current = null;
      editor.destroy();
    };
  }, [initial, access]);
  useLayoutEffect(() => {
    const editor = view.current!;
    if (editor.state.sliceDoc() !== value)
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: value },
        annotations: [
          externalValue.of(true),
          Transaction.addToHistory.of(false),
        ],
      });
  }, [value]);
  useLayoutEffect(() => {
    const editor = view.current!;
    if (editor.state.readOnly !== readOnly)
      editor.dispatch({ effects: access.reconfigure(editable(readOnly)) });
  }, [readOnly, access]);
  return <div ref={parent} className="code-editor" onKeyDown={keepKeys} />;
}

/** CodeMirror's line chunks may contain several changes thousands of
 * columns apart (for example a .circ serialized as one line). */
function differenceTargets(merge: MergeView) {
  return merge.chunks.flatMap((chunk) =>
    chunk.changes.map((change) => ({
      before: {
        from: chunk.fromA + change.fromA,
        to: chunk.fromA + change.toA,
      },
      after: { from: chunk.fromB + change.fromB, to: chunk.fromB + change.toB },
      precise: chunk.precise,
    })),
  );
}
function revealDifference(
  editor: EditorView,
  range: { from: number; to: number },
  scroll: boolean,
) {
  const start = Math.min(range.from, editor.state.doc.length);
  editor.dispatch({
    selection: {
      anchor: Math.min(range.to, editor.state.doc.length),
      head: start,
    },
    effects: scroll
      ? EditorView.scrollIntoView(start, { y: "center", x: "center" })
      : [],
  });
}

/** History is immutable: both sides are read-only and no revert controls are installed. */
export function XmlDiff({
  original,
  revised,
  beforeLabel,
  afterLabel,
  allLines = false,
  plain = false,
  wrap = false,
  ref,
}: {
  original: string;
  revised: string;
  beforeLabel: string;
  afterLabel: string;
  allLines?: boolean;
  plain?: boolean;
  wrap?: boolean;
  ref?: Ref<CodeEditorHandle>;
}) {
  const parent = useRef<HTMLDivElement>(null);
  useSearchEscape(ref, parent);
  const view = useRef<MergeView | null>(null);
  const [targets, setTargets] = useState<ReturnType<typeof differenceTargets>>(
    [],
  );
  const [index, setIndex] = useState(0);
  const following = useRef(false);
  const total = targets.length;
  const showSteps =
    total > 1 ||
    (total === 1 &&
      (Math.max(original.length, revised.length) > 500 || !targets[0].precise));
  const reveal = (to: number) => {
    const merge = view.current;
    const target = targets[to];
    if (!merge || !target) return;
    // Both panes share one vertical scroller. For an insertion, center
    // the side containing the new text. Keep focus on the user's control.
    const insert = target.before.from === target.before.to;
    revealDifference(merge.a, target.before, !insert || !wrap);
    revealDifference(merge.b, target.after, insert || !wrap);
    following.current = true;
    setIndex(to);
  };
  useLayoutEffect(() => {
    const longLines = EditorView.editorAttributes.of({
      "data-long-line": String(
        /[^\n\r]{500}/.test(original) || /[^\n\r]{500}/.test(revised),
      ),
    });
    const merge = new MergeView({
      parent: parent.current!,
      a: {
        doc: original,
        extensions: [
          reviewExtensions(beforeLabel, !plain),
          wrap ? EditorView.lineWrapping : [],
          longLines,
          lineEnding(original),
          editable(true),
        ],
      },
      b: {
        doc: revised,
        extensions: [
          reviewExtensions(afterLabel, !plain),
          wrap ? EditorView.lineWrapping : [],
          longLines,
          lineEnding(revised),
          editable(true),
        ],
      },
      // Bounded detailed diff work for unrelated or minified generated files.
      diffConfig: { scanLimit: 2000, timeout: 100 },
      collapseUnchanged: { margin: 3, minSize: 4 },
    });
    view.current = merge;
    setTargets(differenceTargets(merge));
    setIndex(0);
    return () => {
      view.current = null;
      merge.destroy();
    };
  }, [original, revised, beforeLabel, afterLabel, plain, wrap]);
  useLayoutEffect(() => {
    view.current!.reconfigure({
      collapseUnchanged: allLines ? undefined : { margin: 3, minSize: 4 },
    });
  }, [allLines, original, revised, beforeLabel, afterLabel, plain, wrap]);
  useLayoutEffect(() => {
    if (!wrap || !parent.current || !showSteps) return;
    const host = parent.current;
    let width = host.clientWidth;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (width === host.clientWidth) return;
      width = host.clientWidth;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (following.current) reveal(index);
      });
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [targets, index, wrap]);
  useLayoutEffect(() => {
    // A source swap can also change allLines. Only the freshly
    // measured targets belong to the new merge view.
    if (showSteps) reveal(0);
  }, [targets]);
  return (
    <>
      <div
        ref={parent}
        className="code-diff"
        role="group"
        aria-label="源码对照"
        onWheelCapture={() => {
          following.current = false;
        }}
        onPointerDownCapture={() => {
          following.current = false;
        }}
        onKeyDown={(event) => {
          following.current = false;
          if (
            event.key === "F7" &&
            total > 0 &&
            !event.altKey &&
            !event.metaKey &&
            !event.ctrlKey
          ) {
            event.preventDefault();
            reveal((index + (event.shiftKey ? -1 : 1) + total) % total);
          }
          keepKeys(event);
        }}
      />
      {showSteps && (
        <div className="code-diff-controls">
          {total > 1 && (
            <IconButton
              variant="ghost"
              color="gray"
              aria-label="上一处差异"
              data-tip="上一处差异 · Shift+F7"
              onClick={() => reveal((index + total - 1) % total)}
            >
              <ChevronUp aria-hidden />
            </IconButton>
          )}
          <Button
            variant="ghost"
            color="gray"
            aria-label="定位当前差异"
            onClick={() => reveal(index)}
          >
            <span aria-live="polite">
              差异 {index + 1} / {total}
            </span>
          </Button>
          {total > 1 && (
            <IconButton
              variant="ghost"
              color="gray"
              aria-label="下一处差异"
              data-tip="下一处差异 · F7"
              onClick={() => reveal((index + 1) % total)}
            >
              <ChevronDown aria-hidden />
            </IconButton>
          )}
          {!targets[index]?.precise && <span>范围为近似对照</span>}
        </div>
      )}
    </>
  );
}
