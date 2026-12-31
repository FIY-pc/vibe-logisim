import { useEffect, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Menu, MenuItem, MenuSeparator, MenuSub } from "../shared/Menu";
import { bindingLabel } from "../shared/shortcuts";
import { desktop } from "../shared/transport";
import {
  useDocuments,
  useEditor,
  useFiles,
  useNotices,
  useSettings,
  useShell,
  useView,
} from "../app/hooks";
import { requiresCopy, sourceStatusOf } from "./documents";
import { readerKey } from "./reader/types";
import { readingOnly } from "./filesStore";
import { useWorkbench } from "../app/provider";
import { ProjectExportDialog } from "./ProjectExportDialog";
import type { ExportPlan } from "./projectExport";

/** Document and project commands. */
export function FileMenu({ onExternal }: { onExternal?: () => void }) {
  const { stores, actions } = useWorkbench();
  const view = useView();
  const reader = useFiles((state) =>
    state.editorFocus === "material" ? state.preview : null,
  );
  const reading = useFiles(readingOnly);
  const { doc } = view;
  const status = useDocuments((state) => sourceStatusOf(state, doc));
  const copy = useDocuments((state) => requiresCopy(state, doc));
  const pending = useShell((state) => state.pending);
  const folder = useFiles((state) => state.folder);
  const recentProjects = useFiles((state) => state.recentProjects);
  const recentError = useFiles((state) => state.recentError);
  const shortcuts = useSettings((state) => state.labels);
  const onError = useNotices((state) => state.onError);
  const { workspace, editor: editing } = actions;
  const { newFile, openFile, openFolder, requestClose } = workspace;
  const { setInfoTarget } = stores.files.getState();
  const save = (saveAs = false) => workspace.save(view, saveAs);
  const busy = Boolean(pending);
  const multiple = useEditor(
    (state) => !!state.pages.right || state.pages.left.tabs.length > 1,
  );
  const closing = reader?.name ?? doc?.name;
  const [exporting, setExporting] = useState<ExportPlan | null>(null);
  const currentExport =
    exporting &&
    exporting.source.id === doc?.id &&
    exporting.source.revision === doc.revision;
  useEffect(() => {
    if (exporting && !currentExport) setExporting(null);
  }, [exporting, currentExport]);

  const menu = (
    <Menu
      label="文件"
      trigger={
        <>
          文件
          <ChevronDown aria-hidden />
        </>
      }
      align="start"
    >
      <MenuItem
        shortcut={bindingLabel("Mod+N")}
        onSelect={() => void newFile()}
      >
        新建电路
      </MenuItem>
      <MenuItem shortcut={bindingLabel("Mod+O")} onSelect={openFile}>
        打开…
      </MenuItem>
      <MenuItem onSelect={() => void openFolder()}>打开文件夹…</MenuItem>
      <MenuSub label="打开最近的项目">
        {recentProjects.map((project) => (
          <MenuItem
            key={project.path}
            disabled={busy}
            onSelect={() => void workspace.openRecentProject(project.path)}
          >
            <span title={project.path}>
              {project.name}
              {!project.available && "（路径不可用）"}
              <small className="recent-menu-path">{project.path}</small>
            </span>
          </MenuItem>
        ))}
        {!recentProjects.length && (
          <MenuItem disabled>
            {recentError ? "最近项目暂不可用" : "暂无最近项目"}
          </MenuItem>
        )}
      </MenuSub>
      {folder && (
        <MenuItem disabled={busy} onSelect={() => void workspace.closeFolder()}>
          关闭工作区
        </MenuItem>
      )}
      {!reading && doc && (
        <>
          <MenuSeparator />
          <MenuItem
            shortcut={shortcuts.save}
            disabled={busy}
            onSelect={() => save()}
          >
            {copy ? (desktop() ? "另存副本…" : "下载副本") : "保存"}
          </MenuItem>
          {!copy && (
            <MenuItem
              shortcut={bindingLabel("Mod+Shift+S")}
              disabled={busy}
              onSelect={() => save(true)}
            >
              {desktop() ? "另存为…" : "下载副本"}
            </MenuItem>
          )}
          <MenuItem
            disabled={busy}
            onSelect={() =>
              void workspace.startExport(doc).then(setExporting, onError)
            }
          >
            导出工程…
          </MenuItem>
          <MenuItem
            disabled={
              !doc.path ||
              busy ||
              status?.state === "missing" ||
              status?.state === "unreadable"
            }
            onSelect={() => void workspace.requestReload(view).catch(onError)}
          >
            重新载入
          </MenuItem>
        </>
      )}
      {!reader && doc && multiple && (
        <MenuItem
          shortcut={bindingLabel("Mod+W")}
          disabled={busy}
          onSelect={() => {
            actions.navigation.closeCurrentPage(view);
          }}
        >
          关闭当前标签页
        </MenuItem>
      )}
      {(reader || doc) && (
        <MenuItem
          shortcut={!reader && multiple ? undefined : bindingLabel("Mod+W")}
          disabled={busy}
          onSelect={() =>
            reader
              ? stores.files.getState().closeReader(readerKey(reader))
              : doc && requestClose(doc)
          }
        >
          <span className="close-file-name" title={closing}>
            关闭「{closing}」
          </span>
        </MenuItem>
      )}
      {doc &&
        (!reading ? (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => setInfoTarget(doc.id)}>
              文件信息…
            </MenuItem>
            <MenuItem onSelect={() => void editing.readSource(view)}>
              编辑源文件…
            </MenuItem>
          </>
        ) : (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => stores.files.getState().showCircuit()}>
              返回电路
            </MenuItem>
          </>
        ))}
      {desktop() && onExternal && (
        <>
          <MenuSeparator />
          <MenuItem onSelect={onExternal}>外部连接…</MenuItem>
        </>
      )}
    </Menu>
  );
  return (
    <>
      {menu}
      {doc && currentExport && (
        <ProjectExportDialog
          initialPlan={exporting}
          doc={doc}
          onExport={workspace.exportProject}
          onClose={() => setExporting(null)}
        />
      )}
    </>
  );
}
