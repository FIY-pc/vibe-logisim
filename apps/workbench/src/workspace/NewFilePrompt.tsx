import { TextPrompt } from "../shared/TextPrompt";
import { useFiles } from "../app/hooks";
import { useWorkbench } from "../app/provider";

/** Asks for the name of a new circuit file in the project folder. */
export function NewFilePrompt() {
  const { stores, actions } = useWorkbench();
  const open = useFiles((state) => state.newFilePrompt);
  if (!open) return null;
  return (
    <TextPrompt
      title="新建电路文件"
      initial="circuit.circ"
      onClose={() => stores.files.getState().setNewFilePrompt(false)}
      onSubmit={async (name) => {
        const created = await actions.workspace.createFile(name);
        // The old row's rename/delete shortcuts must not handle the first
        // key on a fresh circuit. Cancellation still returns to the row.
        if (created && stores.documents.getState().active === created.id)
          actions.editor.focusCanvas();
      }}
    />
  );
}
