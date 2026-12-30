import type { StoreApi } from "zustand/vanilla";
import { command } from "../../shared/transport";
import type { ReferenceRead } from "../../../../../sdk/typescript/index.ts";
import type { FilesState } from "../filesStore";
import { binaryFile, noPreview } from "../materialPreview";
import { readerKey, type PreviewFile } from "./types";

interface Link {
  folderId: string;
  path: string;
  pathVersion?: number;
}

/** Resolve and read the bound file in one host request. A second open
 * by name could return a different file than the one that was resolved. */
export async function readLinkedFile(
  link: Link,
  read: ReferenceRead = "content",
) {
  if (read === "content" && binaryFile(link.path)) throw new Error(noPreview);
  const result = await command<PreviewFile & Required<Link>>({
    op: "folderResolve",
    folder_id: link.folderId,
    path: link.path,
    path_version: link.pathVersion,
    read,
  });
  if (result.folderId !== link.folderId || !result.path || !result.revision)
    throw new Error("无法核对资料来源，请从项目中重新打开。");
  if (
    read === "content" &&
    result.data === undefined &&
    result.text === undefined
  )
    throw new Error("未取得资料内容，请从项目中重新打开。");
  return { ...result, name: result.path.split("/").at(-1)! };
}

/** Keep the bytes visible until the reader explicitly accepts new ones.
 * Verifying a hidden tab must never give it focus or resurrect a closed tab. */
export function createReaderActions(files: StoreApi<FilesState>) {
  const pending = new WeakMap<PreviewFile, { reload: boolean }>();
  const checkReader = async (
    source: PreviewFile,
    reload = false,
  ): Promise<PreviewFile | null> => {
    const { folderId, path, pathVersion, fileId } = source;
    if (!folderId || !path || pathVersion === undefined || !fileId)
      return source;
    const tab = files
      .getState()
      .readers.find((item) => readerKey(item) === readerKey(source));
    if (
      !tab ||
      tab.pathVersion !== pathVersion ||
      tab.revision !== source.revision ||
      files.getState().folder?.id !== folderId ||
      pending.get(tab)?.reload
    )
      return null;
    const check = { reload };
    pending.set(tab, check);
    let next: PreviewFile;
    try {
      const result = await readLinkedFile(
        { folderId, path, pathVersion },
        reload ? "content" : "revision",
      );
      if (result.fileId !== fileId) throw new Error("原文件身份已改变。");
      next = reload
        ? result
        : {
            ...tab,
            name: result.name,
            path: result.path,
            pathVersion: result.pathVersion,
            snapshot:
              result.revision !== tab.revision
                ? {
                    changed: true,
                    reason: "文件已更新，当前仍显示打开时的内容。",
                  }
                : undefined,
          };
    } catch (error) {
      next = {
        ...tab,
        snapshot: {
          changed: false,
          reason: error instanceof Error ? error.message : String(error),
        },
      };
    }
    const state = files.getState();
    if (
      pending.get(tab) !== check ||
      state.folder?.id !== folderId ||
      !state.readers.includes(tab)
    )
      return null;
    pending.delete(tab);
    if (
      !reload &&
      next.name === tab.name &&
      next.path === tab.path &&
      next.pathVersion === tab.pathVersion &&
      next.snapshot?.reason === tab.snapshot?.reason &&
      next.snapshot?.changed === tab.snapshot?.changed
    )
      return tab.snapshot ? null : source;
    const active = state.preview && readerKey(state.preview) === readerKey(tab);
    const preview = active
      ? reload
        ? next
        : { ...next, page: state.preview!.page, region: state.preview!.region }
      : state.preview;
    files.setState({
      readers: state.readers.map((other) => (other === tab ? next : other)),
      preview,
    });
    return next.snapshot ? null : next;
  };

  const checkReaders = async () => {
    // Process bounded previews serially, including the background tabs.
    const { readers, preview } = files.getState();
    if (preview) await checkReader(preview);
    for (const tab of readers) {
      if (preview && readerKey(preview) === readerKey(tab)) continue;
      if (files.getState().readers.includes(tab)) await checkReader(tab);
    }
  };
  return { checkReader, checkReaders };
}
