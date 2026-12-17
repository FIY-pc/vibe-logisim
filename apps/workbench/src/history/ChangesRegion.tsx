import { useWorkbench } from "../app/provider";
import { DocumentHistory } from "./DocumentHistory";
import { showRight } from "../shell/store";
import { useDocuments, useShell, useView } from "../app/hooks";

/** The changes tab: the active document's history. */
export function ChangesRegion() {
  const view = useView();
  const { doc, circuit } = view;
  const { actions } = useWorkbench();
  const visible = useShell(
    (state) => state.right === "changes" && showRight(state),
  );
  const mergeDocument = useDocuments((state) => state.mergeDocument);
  return (
    <DocumentHistory
      doc={doc}
      circuit={circuit?.name || null}
      visible={visible}
      onHistory={(op) => actions.editor.history(view, op)}
      onDocument={mergeDocument}
    />
  );
}
