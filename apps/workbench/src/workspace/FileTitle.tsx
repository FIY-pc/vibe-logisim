import { Button, IconButton } from "../design/ui";
import { Save } from "lucide-react";
import { requiresCopy } from "./documents";
import {
  useDocuments,
  useFiles,
  useSettings,
  useShell,
  useView,
} from "../app/hooks";
import { useWorkbench } from "../app/provider";
import { tip } from "../shared/Tooltips";
import { readingOnly } from "./filesStore";
import { within } from "./paths";

/** Show whether an edit writes the file before the first change. */
export function FileTitle() {
  const { actions } = useWorkbench();
  const view = useView();
  const { doc } = view;
  const copy = useDocuments((s) => requiresCopy(s, doc));
  const setInfoTarget = useFiles((state) => state.setInfoTarget);
  const folder = useFiles((state) => state.folder);
  const locked = useShell((state) => state.pending > 0);
  const shortcut = useSettings((state) => state.labels.save);
  const reader = useFiles((state) =>
    readingOnly(state) ? state.preview : null,
  );
  if (reader)
    return (
      <div className="file-title">
        <span className="file-name" data-tip={reader.path || reader.name}>
          {reader.name}
        </span>
        <span className="file-mode">只读资料</span>
      </div>
    );
  if (!doc) return null;
  const automatic = !!(folder && doc.path && within(folder.path, doc.path));
  const status = copy
    ? "工作区副本"
    : doc.dirty
      ? "未保存"
      : automatic
        ? "自动保存"
        : doc.path
          ? "手动保存"
          : "未保存";
  const hint = copy
    ? "原文件不可用，请另存副本"
    : automatic
      ? "项目内的修改和撤销都会写入文件"
      : "保存后写入文件";
  return (
    <div className="file-title">
      <Button
        variant="ghost"
        color="gray"
        className="file-name"
        data-tip={`文件信息与导出
${doc.path || doc.name}`}
        onClick={() => setInfoTarget(doc.id)}
      >
        <span>{doc.name}</span>
      </Button>
      {doc.dirty && (
        <span
          className="dirty-dot"
          role="img"
          aria-label="有未保存的修改"
          data-tip="有未保存的修改"
        />
      )}
      <span className="file-mode" data-tip={hint}>
        {status}
      </span>
      <IconButton
        variant="ghost"
        color="gray"
        aria-label={copy ? "另存副本" : "保存"}
        disabled={locked}
        {...tip(
          `${copy ? "另存副本" : "保存"} ${doc.name}
${hint}`,
          shortcut,
        )}
        onClick={() => actions.workspace.save(view)}
      >
        <Save aria-hidden />
      </IconButton>
    </div>
  );
}
