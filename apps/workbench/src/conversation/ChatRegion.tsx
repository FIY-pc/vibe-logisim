import { Chat } from "./Chat";
import { useConversationReferences } from "./conversationReferences";
import { showRight } from "../shell/store";
import {
  useConversation,
  useFiles,
  useSelection,
  useShell,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** The conversation tab. */
export function ChatRegion() {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const { doc, circuit } = view;
  const selection = useSelection();
  const folder = useFiles((state) => state.folder);
  const quotation = useConversation(
    (state) =>
      state.quotations.find(
        (item) => item.documentId === doc?.id && item.folderId === folder?.id,
      ) ?? null,
  );
  const referenceDrop = useConversation((state) => state.referenceDrop);
  const visible = useShell(
    (state) => state.right === "chat" && showRight(state),
  );
  const { setNotice, onError } = stores.notices.getState();
  const { navigation } = actions;
  const followConversationReference = useConversationReferences({
    doc,
    folder,
    onCircuit: (name, id) => navigation.focusObject(view, name, id),
    onDocument: actions.workspace.showDocument,
    beginVisit: actions.workspace.beginVisit,
    onPreview: (file) => {
      stores.files.getState().setPreview(file);
      stores.shell.getState().closeDrawers();
    },
    onNotice: setNotice,
    onError,
  });
  return (
    <Chat
      onNewCircuit={() => void actions.workspace.newFile()}
      visible={visible}
      doc={doc}
      circuit={circuit?.name || null}
      onError={onError}
      // The host reloads or closes the documents whose files the undo
      // changed and broadcasts that; only the file tree is read again.
      onFilesChanged={async () => stores.files.getState().refreshTree()}
      folder={folder}
      selection={selection}
      quotation={quotation}
      referenceDrop={referenceDrop}
      onFollowReference={(href, message) =>
        followConversationReference(href, message.context)
      }
      onQuoted={stores.conversation.getState().takeQuotation}
    />
  );
}
