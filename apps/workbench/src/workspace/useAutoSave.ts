import { useDocuments, useFiles } from "../app/hooks";
import { within } from "./paths";

/** Reflect the host's save policy. A new circuit always needs an explicit destination. */
export function useAutoSave(path: string | null | undefined) {
  const mode = useDocuments((state) => state.autoSaveMode);
  const folder = useFiles((state) => state.folder);
  return !!(
    path &&
    (mode === "all" ||
      (mode === "project" && folder && within(folder.path, path)))
  );
}
