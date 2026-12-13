import { ChevronDown, FolderOpen, GraduationCap, Settings } from "lucide-react";
import { useClassroom } from "../classroom/Classroom";
import { FeedbackMenu, type FeedbackController } from "../shell/Feedback";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuSeparator,
  MenuSub,
} from "../shared/Menu";
import { bindingLabel } from "../shared/shortcuts";
import { desktop } from "../shared/transport";
import {
  useDocuments,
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

/** Document and project commands. */
export function FileMenu() {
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
  return (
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
      <MenuItem
        icon={<FolderOpen aria-hidden />}
        onSelect={() => void openFolder()}
      >
        打开文件夹…
      </MenuItem>
      <MenuSub label="打开最近的项目">
        {recentProjects.map((project) => (
          <MenuItem
            key={project.path}
            disabled={busy}
            onSelect={() =>
              void workspace.openFolderAt(project.path).catch(onError)
            }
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
      {(reader || doc) && (
        <MenuItem
          shortcut={bindingLabel("Mod+W")}
          disabled={busy}
          onSelect={() =>
            reader
              ? stores.files.getState().closeReader(readerKey(reader))
              : doc && requestClose(doc)
          }
        >
          {reader ? "关闭资料" : "关闭文档"}
        </MenuItem>
      )}
      {doc &&
        (!reading ? (
          <>
            <MenuSeparator />
            <MenuItem onSelect={() => setInfoTarget(doc.id)}>
              文件信息与导出…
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
    </Menu>
  );
}

export function SettingsMenu({ feedback }: { feedback: FeedbackController }) {
  const accelerateCanvas = useSettings((state) => state.accelerateCanvas);
  const { stores } = useWorkbench();
  const classroom = useClassroom();
  const shortcut = useSettings((state) => state.labels.review);
  const right = useShell((state) => state.right);
  const { doc } = useView();
  const folder = useFiles((state) => state.folder);
  return (
    <>
      <Menu
        label="设置与帮助"
        title="设置、课堂与帮助"
        trigger={<Settings aria-hidden />}
      >
        {(doc || folder) && (
          <MenuItem
            shortcut={shortcut}
            onSelect={() =>
              stores.shell.getState().setSide("review", (shown) => !shown)
            }
          >
            显示 / 隐藏工作栏（
            {right === "chat" ? "对话" : right === "changes" ? "改动" : "连接"}
            ）
          </MenuItem>
        )}
        <MenuItem
          icon={<GraduationCap size={16} />}
          title={classroom.status || undefined}
          trailing={classroom.sharing ? "自动同步" : undefined}
          onSelect={classroom.show}
        >
          课堂管理…
        </MenuItem>
        <MenuItem
          shortcut={bindingLabel("Mod+,")}
          onSelect={() => stores.settings.getState().setOpen(true)}
        >
          快捷键设置…
        </MenuItem>
        <MenuCheckboxItem
          checked={accelerateCanvas}
          onCheckedChange={stores.settings.getState().setCanvasAcceleration}
          title="缩放时复用对齐到相同像素的元件轮廓。遇到显示异常时可关闭。"
        >
          加速画布绘制
        </MenuCheckboxItem>
        <MenuSub label="帮助与反馈">
          <FeedbackMenu feedback={feedback} />
        </MenuSub>
      </Menu>
      {classroom.dialog}
    </>
  );
}
