import { memo, useState } from "react";
import { FilePreview, type PreviewFile } from "./FilePreview";
import { useDocuments, useFiles } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { readerKey } from "./reader/types";
import { previewFailure } from "./materialPreview";
import { Button } from "../design/ui";
import type { ReferenceInput } from "../conversation/references";

function ReaderWarning({ file }: { file: PreviewFile }) {
  const { actions } = useWorkbench();
  const [busy, setBusy] = useState(false);
  if (!file.snapshot) return null;
  const { reason, changed } = file.snapshot;
  return (
    <div role="status" className="reader-source-warning">
      <span>{changed ? reason : "仅显示先前打开的内容。" + reason}</span>
      <Button
        variant="soft"
        color="gray"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void actions.workspace
            .checkReader(file, changed)
            .finally(() => setBusy(false));
        }}
      >
        {busy ? "正在检查…" : changed ? "载入新版" : "重新检查"}
      </Button>
    </div>
  );
}

/** Keep the reader's expensive document tree independent of workspace updates.
 * Only the material and the document receiving quotations affect this region. */
export const FilePreviewRegion = memo(function FilePreviewRegion() {
  const { stores, actions } = useWorkbench();
  const documentId = useDocuments(
    (state) => state.docs.find((doc) => doc.id === state.active)?.id ?? null,
  );
  const preview = useFiles((state) => state.preview);
  if (!preview) return null;
  const showComposer = () => {
    stores.shell.getState().setRight("chat");
    stores.shell.getState().setSide("review", true);
  };
  const quotePath = () => {
    const { path, folderId } = preview;
    if (
      !path ||
      !documentId ||
      !folderId ||
      stores.files.getState().folder?.id !== folderId
    )
      return;
    stores.conversation.getState().queueQuotation({
      folderId,
      id: crypto.randomUUID(),
      documentId,
      files: { folderId, paths: [path], pathOnly: true },
    });
    showComposer();
  };
  const quote = async (reference: ReferenceInput) => {
    if (!documentId) {
      stores.notices.getState().onError(new Error("打开电路后可以引用资料"));
      return;
    }
    if (preview.snapshot) return;
    if (preview.fileId && reference.kind === "material") {
      const opening = stores.documents.getState().opening(documentId);
      const visit = stores.files.getState().visit;
      const ticket = visit.current;
      const source = await actions.workspace.checkReader(preview);
      if (
        !source ||
        visit.current !== ticket ||
        stores.documents.getState().active !== documentId ||
        stores.documents.getState().opening(documentId) !== opening ||
        !stores.files.getState().preview ||
        readerKey(stores.files.getState().preview!) !== readerKey(preview)
      )
        return;
      reference = {
        ...reference,
        label: source.name,
        path: source.path!,
        pathVersion: source.pathVersion,
      };
    }
    stores.conversation.getState().queueQuotation({
      folderId: preview.folderId ?? stores.files.getState().folder?.id,
      id: crypto.randomUUID(),
      documentId,
      references: [reference],
    });
    showComposer();
  };
  return (
    <section className="document-reader" aria-label="资料阅读器">
      <ReaderWarning key={readerKey(preview)} file={preview} />
      <FilePreview
        key={
          readerKey(preview) +
          ":" +
          (preview.revision || preview.pathVersion || "")
        }
        file={preview}
        canQuote={!!documentId && !preview.snapshot}
        onError={stores.notices.getState().onError}
        onActivate={() => stores.files.getState().setEditorFocus("material")}
        onQuote={quote}
        onQuotePath={
          preview.folderId &&
          preview.path &&
          previewFailure(preview.unavailable)
            ? quotePath
            : undefined
        }
      />
    </section>
  );
});
