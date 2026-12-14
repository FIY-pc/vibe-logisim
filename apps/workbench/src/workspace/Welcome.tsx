import {
  CircuitBoard,
  FilePlus2,
  FolderTree,
  FolderOpen,
  RefreshCw,
  X,
} from "lucide-react";
import { brandName, brandWordmark } from "../../brand";
import { useDocuments, useFiles, useShell, useSettings } from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { bindingLabel } from "../shared/shortcuts";
import { fullText } from "../shared/Tooltips";
import { desktop } from "../shared/transport";

/** Start a circuit immediately, or return to a project kept by the host. */
export function Welcome() {
  const {
    actions: { workspace },
    stores,
  } = useWorkbench();
  const mode = useDocuments((state) => state.autoSaveMode);
  const folder = useFiles((state) => state.folder);
  const projects = useFiles((state) => state.recentProjects);
  const loading = useFiles((state) => state.recentLoading);
  const error = useFiles((state) => state.recentError);
  const pending = useShell((state) => Boolean(state.pending));
  const railHidden = useShell((state) => state.narrow || !state.visible.rail);
  const keys = useSettings((state) => state.labels);
  const chooseFiles = () => {
    stores.shell.getState().setResourceTab("files");
    stores.shell.getState().revealFiles();
    requestAnimationFrame(() => {
      const tree = document.querySelector<HTMLElement>(
        "#workspace-projects .resource-pane:not([hidden]) .file-tree",
      );
      if (!tree || !tree.getClientRects().length) return;
      const target =
        tree.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
        tree.querySelector<HTMLElement>('[role="treeitem"]') ??
        tree;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    });
  };
  return (
    <div className="welcome">
      <div className={`welcome-content${folder ? " welcome-in-project" : ""}`}>
        <header className="welcome-heading">
          {folder && <p className="welcome-eyebrow">当前项目</p>}
          <h1 {...fullText(folder?.name)}>
            {folder ? (
              folder.name
            ) : (
              <img src={brandWordmark} alt={brandName} draggable={false} />
            )}
          </h1>
          {folder && (
            <p className="welcome-location" {...fullText(folder.path)}>
              {folder.path}
            </p>
          )}
          <p>
            {folder
              ? mode === "off"
                ? "自动保存已关闭，请手动保存。"
                : "编辑和撤销都会自动写回文件。"
              : "无需登录即可搭建电路、运行仿真。"}
          </p>
        </header>
        <div className="welcome-columns">
          <section
            className="welcome-start"
            aria-labelledby="welcome-start-title"
          >
            <h2 id="welcome-start-title">{folder ? "项目文件" : "开始"}</h2>
            {folder && railHidden && (
              <button
                className="welcome-action"
                onClick={chooseFiles}
                aria-controls="workspace-projects"
              >
                <FolderTree size={21} aria-hidden />
                <span>
                  <strong>浏览项目文件</strong>
                </span>
                {keys.rail && <kbd>{keys.rail}</kbd>}
              </button>
            )}
            <button
              className="welcome-action"
              data-action="new-circuit"
              disabled={pending}
              onClick={() => void workspace.newFile()}
            >
              <FilePlus2 size={21} aria-hidden="true" />
              <span>
                <strong>新建电路</strong>
                <small>
                  {folder
                    ? "在项目中创建 .circ 文件"
                    : "从空白开始，首次保存时命名"}
                </small>
              </span>
              <kbd>{bindingLabel("Mod+N")}</kbd>
            </button>
            <button
              className="welcome-action"
              disabled={pending}
              onClick={workspace.openFile}
            >
              <CircuitBoard size={21} aria-hidden="true" />
              <span>
                <strong>打开电路…</strong>
                <small>
                  {!desktop()
                    ? "导入 .circ 文件，保存时下载副本"
                    : mode === "all"
                      ? "已有电路会自动保存"
                      : folder && mode === "project"
                        ? "项目外的电路需要手动保存"
                        : "打开单个 .circ 文件，手动保存"}
                </small>
              </span>
              <kbd>{bindingLabel("Mod+O")}</kbd>
            </button>
            <button
              className="welcome-action"
              disabled={pending}
              onClick={() => void workspace.openFolder()}
            >
              <FolderOpen size={21} aria-hidden="true" />
              <span>
                <strong>
                  {folder ? "打开其他项目文件夹…" : "打开项目文件夹…"}
                </strong>
                {!folder && (
                  <small>
                    {mode === "off"
                      ? "项目内的电路需要手动保存"
                      : "项目内的编辑和撤销会自动保存"}
                  </small>
                )}
              </span>
            </button>
          </section>
          {!folder && (
            <section
              className="welcome-recent"
              aria-labelledby="welcome-recent-title"
              aria-busy={loading}
            >
              <div className="welcome-section-heading">
                <h2 id="welcome-recent-title">最近项目</h2>
                <button
                  className="welcome-icon"
                  aria-label="刷新最近项目"
                  title="刷新最近项目"
                  disabled={loading || pending}
                  onClick={() => void workspace.refreshRecentProjects()}
                >
                  <RefreshCw size={15} />
                </button>
              </div>
              {error ? (
                <div className="welcome-recent-empty" role="alert">
                  <p>最近项目暂不可用</p>
                  <p>{error}</p>
                  <button
                    className="welcome-link"
                    onClick={() => void workspace.refreshRecentProjects()}
                  >
                    重新读取
                  </button>
                </div>
              ) : projects.length ? (
                <ul className="welcome-projects">
                  {projects.map((project) => (
                    <li key={project.path}>
                      <button
                        className="welcome-project"
                        title={project.path}
                        disabled={pending}
                        onClick={() =>
                          void workspace.openRecentProject(project.path)
                        }
                      >
                        <span className="welcome-project-name">
                          {project.name}
                        </span>
                        <span className="welcome-project-path">
                          {project.path}
                        </span>
                        {!project.available && (
                          <span className="welcome-project-unavailable">
                            路径不可用 · 请检查位置或磁盘连接
                          </span>
                        )}
                      </button>
                      <button
                        className="welcome-icon welcome-forget"
                        aria-label={`从最近项目移除 ${project.name}`}
                        title="仅从列表移除，不删除文件"
                        disabled={pending}
                        onClick={() =>
                          void workspace.forgetRecentProject(project.path)
                        }
                      >
                        <X size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="welcome-recent-empty" role="status">
                  <p>{loading ? "正在读取最近项目…" : "还没有打开过项目"}</p>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
