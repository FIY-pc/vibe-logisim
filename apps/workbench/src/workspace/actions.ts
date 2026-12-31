import {
  transferBindings,
  saveArtwork,
  prepareCopy,
} from "../peripherals/binding";
import { absolutePath, type ProjectFolder } from "./Files";
import { workbench, desktop, openPath, savePath } from "../shared/transport";
import type { Document } from "../shared/types";
import { chooseFolder, openFolderPath } from "./useFolderPicker";
import type { Stores } from "../app/createWorkbench";
import { currentView, type View } from "../app/view";

import { downloadCircuit } from "./download";
import {
  exportProject,
  previewProjectExport,
  type ExportPlan,
  type ExportTarget,
} from "./projectExport";
import { requiresCopy } from "./documents";
import { within, samePath } from "./paths";
import { createReaderActions } from "./reader/sources";

/** Opening, saving, reloading and closing documents, and the project folder. */
export function createWorkspaceActions(stores: Stores) {
  const { documents, editor, files, notices, shell } = stores;
  const readers = createReaderActions(files);
  const busy = <T>(action: () => Promise<T>) => shell.getState().busy(action);
  const onError = (error: unknown) => notices.getState().onError(error);
  let recentRequest = 0;
  const refreshRecentProjects = async () => {
    const request = ++recentRequest;
    files.setState({ recentLoading: true });
    try {
      const recentProjects = await workbench.request({
        op: "folderRecent",
      });
      if (request === recentRequest)
        files.setState({
          recentProjects,
          recentError: "",
          recentLoading: false,
        });
    } catch (error) {
      if (request === recentRequest)
        files.setState({ recentError: String(error), recentLoading: false });
    }
  };
  const forgetRecentProject = (path: string) =>
    busy(async () => {
      ++recentRequest;
      await workbench.request({ op: "folderForget", path });
      notices.getState().clearFileError("open");
      await refreshRecentProjects();
    }).catch((error) => {
      files.setState({ recentLoading: false });
      onError(error);
    });
  const beginVisit = () => {
    const { visit } = files.getState();
    const request = visit.next();
    notices.getState().clearFileError("open");
    return () => request === visit.current;
  };
  const failedToOpen = (name: string, error: unknown, retry?: () => void) => {
    const why = error instanceof Error ? error.message : String(error);
    notices
      .getState()
      .onError("未能打开「" + name + "」 · " + why, undefined, "open", retry);
  };
  /** New documents open at their main circuit. Open ones keep their path. */
  const showDocument = (d: Document) => {
    notices.getState().clearFileError("open");
    if (!files.getState().folder && !documents.getState().docs.length) {
      shell
        .getState()
        .setResourceTab(d.circuits.length > 1 ? "circuits" : "components");
      if (!shell.getState().narrow) shell.getState().revealFiles();
    }
    shell.getState().closeDrawers();
    files.getState().showCircuit();
    documents.getState().update(d);
  };

  // Opening a document also activates it in the host. Keep background
  // results as tabs, but never overwrite a newer view or steal focus from
  // a material, another document or a later command. After overlapping
  // opens settle, align the host for the next launch.
  let opening = 0,
    restoreActive = false;
  const loadDocument = async (
    name: string,
    load: () => Promise<Document>,
    retry?: () => void,
  ) => {
    const current = beginVisit();
    const folderId = files.getState().folder?.id;
    opening++;
    try {
      const result = await busy(load);
      const state = documents.getState();
      const existing = state.docs.find((doc) => doc.id === result.id);
      if (current()) {
        const selected = existing ?? result;
        showDocument(selected);
        return selected;
      }
      restoreActive = true;
      if (files.getState().folder?.id !== folderId) {
        await state.refreshWorkspace();
      } else if (!existing) {
        state.setDocs((docs) => [...docs, result]);
      }
    } catch (error) {
      if (current()) failedToOpen(name, error, retry);
    } finally {
      if (--opening === 0 && restoreActive) {
        restoreActive = false;
        const state = documents.getState();
        if (!state.active && state.docs[0]) {
          // Keep a later failed-open message when the first successful
          // document only becomes available in the background.
          const previous = notices.getState();
          state.setActive(state.docs[0].id);
          if (previous.errorAction === "open")
            notices
              .getState()
              .onError(
                previous.error,
                undefined,
                "open",
                previous.retryOpen ?? undefined,
              );
        }
        const id = documents.getState().active;
        if (id) void workbench.request({ op: "activate", id }).catch(onError);
      }
    }
  };

  /** A new circuit: a file in the project folder when one is open, named in
   * a prompt; otherwise an unnamed document. */
  const newFile = () => {
    if (files.getState().folder) {
      files.getState().setNewFilePrompt(true);
      return Promise.resolve();
    }
    return loadDocument("未命名.circ", () => workbench.create("未命名.circ"));
  };

  /** Creates a circuit file in the project folder and opens it. */
  const createFile = async (name: string) => {
    const folder = files.getState().folder;
    if (!folder) return;
    if (/[\\/]/.test(name)) throw new Error("文件名不能包含路径分隔符");
    const path = name.endsWith(".circ") ? name : name + ".circ";
    const current = beginVisit();
    await workbench.request({
      op: "folderCreate",
      folder_id: folder.id,
      path,
      directory: false,
    });
    if (files.getState().folder?.id !== folder.id) return;
    files.getState().refreshTree();
    if (current()) return openDocument(absolutePath(folder.path, path));
  };

  // Never delay the system picker (or its required user gesture) for a hint.
  // Preserve the order of open and cancel even over separate HTTP requests.
  let pickerHint: Promise<null | void> | undefined;
  const prepareOpen = (active: boolean) => {
    const send = () =>
      workbench.request({ op: "prepareOpen", active }).catch(() => {});
    pickerHint = pickerHint?.then(send) ?? send();
  };
  const cancelOpen = () => prepareOpen(false);

  /** Asks for a circuit file: the system dialog in the desktop app, otherwise the upload input. */
  const openFile = () => {
    if (!desktop()) {
      const input = files.getState().uploadInput.current;
      if (!input) return;
      prepareOpen(true);
      input.addEventListener("cancel", cancelOpen, { once: true });
      input.click();
      return;
    }
    prepareOpen(true);
    void busy(openPath)
      .then((path) => (path ? openDocument(path) : undefined))
      .catch(onError)
      .finally(cancelOpen);
  };

  /** Opens a circuit file from the project folder; an open one is only shown. */
  const openDocument = (path: string): Promise<Document | undefined> => {
    const { docs, active } = documents.getState();
    const open = docs.find((d) => d.path && samePath(d.path, path));
    if (!open) {
      const name = path.split(/[\\/]/).at(-1) || path;
      return loadDocument(
        name,
        () => workbench.open(path),
        () => void openDocument(path),
      );
    }
    // Returning to an open document also dismisses the narrow file drawer.
    notices.getState().clearFileError("open");
    shell.getState().closeDrawers();
    files.getState().showCircuit();
    if (open.id !== active) {
      documents.getState().setActive(open.id);
      void workbench.request({ op: "activate", id: open.id }).catch(onError);
    }
    return Promise.resolve(open);
  };

  /** Imports a circuit file chosen in the upload input. */
  const importFile = (file: File) =>
    loadDocument(
      file.name,
      async () => workbench.importXml(file.name, await file.text()),
      openFile,
    ).finally(cancelOpen);

  const needsCopy = (target: Document) =>
    requiresCopy(documents.getState(), target);
  const needsDecision = (target: Document) => target.dirty || needsCopy(target);

  /** Saves to the document's file, or asks where (outside the desktop app: downloads a copy). */
  const saveDocument = async (
    target: Document,
    saveAs = false,
  ): Promise<Document | null> => {
    const copy = needsCopy(target);
    let path = saveAs || copy ? null : target.path;
    let target_revision: string | undefined;
    if (!path) {
      if (!desktop()) {
        await downloadCircuit(target);
        return null;
      }
      const name = copy
        ? target.name.replace(/\.circ$/i, "") + "-副本.circ"
        : target.path || target.name;
      path = await savePath(name);
      if (!path) return null;
      if (copy && target.path && samePath(path, target.path))
        throw new Error("原文件已变化，请为副本选择另一个文件名。");
      const destination = await workbench.request({
        op: "saveTarget",
        path,
      });
      target_revision = destination.revision || undefined;
    }
    if (path !== target.path && target.path) await prepareCopy(target);
    const saved = await workbench.save(target, { path, target_revision });
    transferBindings(target, saved, undefined, true);
    // The mounted view reads both files when it receives the new path.
    // Publish that path only after the sidecar has its final digest.
    try {
      await saveArtwork(saved);
    } catch (e) {
      onError(
        "电路已保存，作品未保存。" +
          (e instanceof Error ? e.message : String(e)),
      );
    }
    documents.getState().mergeDocument(saved, target.revision);
    if (notices.getState().errorRevision?.id === target.id)
      notices.getState().clearFileError("save");
    return saved;
  };

  const save = ({ doc }: View, saveAs = false) => {
    if (!doc) return;
    const opening = documents.getState().opening(doc.id);
    return busy(() => saveDocument(doc, saveAs)).catch((e) => {
      const state = documents.getState();
      if (opening !== state.opening(doc.id)) return;
      notices
        .getState()
        .onError(
          "未保存「" +
            doc.name +
            "」 · " +
            (e instanceof Error ? e.message : String(e)),
          doc,
          "save",
        );
    });
  };

  const closeDocument = async (target: Document, discard = false) => {
    if (!files.getState().folder && documents.getState().active === target.id)
      await workbench.request({ op: "agent", method: "stop", args: {} });
    await busy(() => workbench.close(target, discard));
    const index = documents
      .getState()
      .docs.findIndex((d) => d.id === target.id);
    documents
      .getState()
      .setDocs((previous) => previous.filter((d) => d.id !== target.id));
    if (documents.getState().active === target.id) {
      const { docs } = documents.getState();
      const next = docs[index] ?? docs.at(-1);
      documents.getState().setActive(next?.id || null);
      if (next) await workbench.request({ op: "activate", id: next.id });
    }
    // A run of the closed document ends on the host, which sends `ended` to
    // this window like any other run event.
  };

  /** Closes a document, first asking what to do with unsaved changes. */
  const requestClose = (target: Document) => {
    if (!needsDecision(target)) {
      void closeDocument(target).catch(onError);
      return;
    }
    const copy = needsCopy(target);
    notices.getState().setDecision({
      title: `关闭 ${target.name}？`,
      message: copy
        ? "原文件已变化或无法读取。关闭后将丢弃工作区中的这份副本。"
        : "还有未保存的修改。",
      actions: [
        {
          label: copy ? "放弃副本" : "不保存",
          run: () => closeDocument(target, true),
        },
        {
          label: copy
            ? desktop()
              ? "另存并关闭"
              : "下载副本"
            : desktop() || target.path
              ? "保存并关闭"
              : "下载副本",
          primary: true,
          run: async () => {
            const saved = await busy(() => saveDocument(target));
            if (!saved) return false;
            await closeDocument(saved);
          },
        },
      ],
    });
  };

  /** Replaces the document with its source file, asking first when it has unsaved changes. */
  const requestReload = async ({ doc }: View) => {
    if (!doc) return;
    const status = await workbench.sourceStatus(doc.id);
    if (status.state !== "unchanged" && status.state !== "modified")
      throw new Error(
        status.state === "missing"
          ? "原文件已被移除，可以另存为保留当前文档。"
          : "无法读取源文件",
      );
    const reload = async (discard: boolean) => {
      const next = await busy(() =>
        workbench.request({
          op: "reload",
          id: doc.id,
          revision: doc.revision,
          source_revision: status.revision,
          discard,
        }),
      );
      documents.getState().mergeDocument(next, doc.revision);
    };
    if (!doc.dirty) {
      await reload(false);
      return;
    }
    notices.getState().setDecision({
      title: `重新载入 ${doc.name}？`,
      message: "当前未保存的修改将被源文件替换；载入后仍可撤销。",
      actions: [{ label: "重新载入", primary: true, run: () => reload(true) }],
    });
  };

  /** Shows a newly opened project folder in the rail. The circuits of the
   * previous folder close with it, as when an editor opens a folder in
   * place; one with unsaved changes stays open. */
  const onFolder = (next: ProjectFolder) => {
    beginVisit();
    documents.getState().invalidate();
    files.getState().setFolder(next);
    shell.getState().setResourceTab("files");
    void refreshRecentProjects();
    shell.getState().revealFiles();
    for (const doc of documents.getState().docs)
      if (doc.path && !needsDecision(doc) && !within(next.path, doc.path))
        void closeDocument(doc).catch(onError);
  };
  const openFolderAt = (path: string) =>
    busy(() => openFolderPath(path, onFolder, onError));
  const openRecentProject = (path: string): Promise<void> => {
    const current = beginVisit();
    return openFolderAt(path).catch((error) => {
      if (!current()) return;
      failedToOpen(path, error, () => void openRecentProject(path));
      void refreshRecentProjects();
    });
  };
  /** Stops the current answer before asking about drafts, then closes the
   * workspace in one host operation. Cancelling never closes a subset. */
  const closeFolder = () =>
    busy(async () => {
      const folder = files.getState().folder;
      if (!folder) return;
      await workbench.request({ op: "agent", method: "stop", args: {} });
      await documents.getState().refreshWorkspace();
      if (files.getState().folder?.id !== folder.id) return;
      const targets = documents.getState().docs;
      const dirty = targets.filter(needsDecision);
      const copies = dirty.filter(needsCopy);
      const finish = async (save: boolean) =>
        busy(async () => {
          const expected = {
            ...Object.fromEntries(targets.map((d) => [d.id, d.revision])),
          };
          if (save) {
            for (const target of dirty) {
              const saved = await saveDocument(target);
              // Cancelled Save As, or a browser download: keep every tab open.
              if (!saved) return false;
              expected[saved.id] = saved.revision;
            }
          }
          await workbench.request({
            op: "folderClose",
            folder_id: folder.id,
            documents: expected,
            discard: save ? false : dirty.map((target) => target.id),
          });
          documents.getState().invalidate();
          if (files.getState().folder?.id !== folder.id) return;
          documents.getState().setDocs([]);
          documents.getState().setActive(null);
          editor.getState().navigation.next();
          editor.getState().setPlace(null);
          files.getState().setFolder(null);
          files.getState().setNewFilePrompt(false);
          stores.conversation.getState().pruneWorkspace(undefined, []);
          stores.conversation.getState().setReferenceDrop(false);
        });
      if (!dirty.length) {
        await finish(true);
        return;
      }
      notices.getState().setDecision({
        title: "关闭工作区？",
        message: [
          "关闭全部 " + targets.length + " 份文档。",
          ...dirty.map(
            (d) =>
              d.name +
              " · " +
              (copies.includes(d) ? "原文件已变化或无法读取" : "未保存"),
          ),
          copies.length ? "保留副本需要选择另存位置。" : "",
        ]
          .filter(Boolean)
          .join("\n"),
        actions: [
          { label: "不保存并关闭", run: () => finish(false) },
          {
            label:
              desktop() || dirty.every((d) => d.path && !copies.includes(d))
                ? "保存并关闭"
                : "下载副本",
            primary: true,
            run: () => finish(true),
          },
        ],
      });
    }).catch(onError);
  const openFolder = () =>
    chooseFolder(
      openFolderAt,
      () => files.getState().setFolderPrompt(true),
      (error) => notices.getState().onError(error, undefined, "open"),
    );

  /** Asks the host about the active document's file when the window regains
   * focus. Nothing else: every request the host answers has already looked at
   * the open documents' files and broadcast what it found (`change`,
   * `source`), so the window neither polls nor checks after its requests. */
  const watchSource = () => {
    const check = () => {
      void documents.getState().recheck();
      const { preview } = files.getState();
      if (preview) void readers.checkReader(preview);
    };
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  };

  return {
    ...readers,
    beginVisit,
    openRecentProject,
    showDocument,
    // Start in the menu event, never in a render effect. A plain project has
    // no choice to make, so continue straight to the save picker or download.
    startExport: async (doc: Document) => {
      if (shell.getState().pending) return null;
      return busy(async () => {
        const plan = await previewProjectExport(doc);
        const current = currentView(stores).doc;
        if (
          current?.id !== doc.id ||
          current.revision !== doc.revision ||
          current.path !== doc.path
        )
          throw Error("当前工程已变更，请重新导出。");
        if (plan.logisim || plan.incomplete) return plan;
        await exportProject(plan, "vibe", notices.getState());
        return null;
      });
    },
    exportProject: (plan: ExportPlan, target: ExportTarget) =>
      busy(() => exportProject(plan, target, notices.getState())),
    newFile,
    createFile,
    openFile,
    openDocument,
    importFile,
    saveDocument,
    save,
    closeDocument,
    requestClose,
    requestReload,
    onFolder,
    refreshRecentProjects,
    forgetRecentProject,
    openFolder,
    closeFolder,
    openFolderAt,
    watchSource,
  };
}
export type WorkspaceActions = ReturnType<typeof createWorkspaceActions>;
