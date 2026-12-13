import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  ChevronDown,
  ChevronRight,
  History,
  RefreshCw,
  Undo2,
} from "lucide-react";
import { ActionRow, Button, IconButton } from "../design/ui";
import { DialogBody, DialogFooter, DialogFrame } from "../shared/Dialog";
import { DecisionDialog } from "../shared/DecisionDialog";
import type { CodeEditorHandle } from "../shared/CodeEditor";
import { fullText } from "../shared/Tooltips";
import { command } from "../shared/transport";
import type { ProjectFolder } from "./Files";
import { FileComparison, type FileDetail } from "./FileComparison";

export interface FileChange {
  id: string;
  title: string;
  at: number;
  undoable: boolean;
  undone?: boolean;
  movement?: { from: string; to: string };
  files: { path: string; kind: "added" | "deleted" | "modified" }[];
}
type FileItem = FileChange["files"][number];
const kindName = { added: "新增", deleted: "删除", modified: "修改" };
const effect = {
  added: "移除新增项",
  deleted: "恢复删除项",
  modified: "还原内容",
};
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const count = (entry: FileChange) =>
  entry.movement ? "移回原处" : "撤销 " + entry.files.length + " 项";

function PathLabel({ path }: { path: string }) {
  const split = path.lastIndexOf("/") + 1;
  return (
    <span className="file-history-path">
      {split > 0 && <small>{path.slice(0, split)}</small>}
      <b>{path.slice(split)}</b>
    </span>
  );
}
function FileHeading({ path }: { path: string }) {
  if (path.length <= 38) return <h3>{path}</h3>;
  return (
    <details className="file-comparison-path">
      <summary {...fullText(path)} aria-label={"查看完整路径 " + path}>
        <span>{path.slice(path.lastIndexOf("/") + 1)}</span>
      </summary>
      <div tabIndex={0}>{path}</div>
    </details>
  );
}
function UndoScope({
  entry,
  folder,
}: {
  entry: FileChange;
  folder: ProjectFolder;
}) {
  const { movement, files } = entry;
  return (
    <div className="file-undo-scope">
      <div>{folder.path}</div>
      <ul tabIndex={0} aria-label="将写入的路径">
        {movement ? (
          <>
            <li>
              <strong>从</strong>
              <span>{movement.to}</span>
            </li>
            <li>
              <strong>移回</strong>
              <span>{movement.from}</span>
            </li>
          </>
        ) : (
          files.map((file) => (
            <li key={file.path}>
              <strong data-effect={file.kind}>{effect[file.kind]}</strong>
              <span>{file.path}</span>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

function navigate(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const buttons = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    ),
  );
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next =
    event.key === "ArrowDown"
      ? Math.min(buttons.length - 1, index + 1)
      : event.key === "ArrowUp"
        ? Math.max(0, index - 1)
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : null;
  if (next === null) return;
  event.preventDefault();
  const target = buttons[next];
  target.focus();
  if (target.hasAttribute("data-file")) target.click();
}

interface Props {
  folder: ProjectFolder;
  /** From the conversation, never substitute the newest entry for an expired turn. */
  turn?: { id: string; undone?: boolean; warning?: string };
  writing?: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
  run?: (undo: () => Promise<void>) => Promise<void>;
}

export function FileHistoryDialog({
  folder,
  turn,
  writing = false,
  onClose,
  onChanged,
  run,
}: Props) {
  const [entries, setEntries] = useState<FileChange[] | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<{
    id: string;
    path?: string;
  } | null>(null);
  const [comparison, setComparison] = useState<{
    file: FileItem;
    detail?: FileDetail;
    error?: string;
  } | null>(null);
  const [retry, setRetry] = useState(0);
  const [confirm, setConfirm] = useState<FileChange | null>(null);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<{
    id: string;
    warning?: string;
  } | null>(null);
  const search = useRef<CodeEditorHandle>(null);
  const inFlight = useRef(false);
  const list = useRef<HTMLElement>(null);
  const recordedOnly = !!turn || writing;
  useEffect(() => {
    let live = true;
    setEntries(null);
    setConfirm(null);
    setError("");
    void command<FileChange[]>({
      op: "folderHistory",
      folder_id: folder.id,
      recorded_only: recordedOnly,
    })
      .then((result) => {
        if (!live) return;
        const list = turn
          ? result.filter((entry) => entry.id === turn.id)
          : result;
        setEntries(list);
        setSelection((old) =>
          list.some((item) => item.id === old?.id) ? old : null,
        );
      })
      .catch((e) => {
        if (live) setError(message(e));
      });
    return () => {
      live = false;
    };
  }, [folder.id, turn?.id, recordedOnly, refresh]);

  const entry = entries?.find((e) => e.id === selection?.id) ?? entries?.[0];
  const file =
    entry?.files.find((f) => f.path === selection?.path) ?? entry?.files[0];
  useEffect(() => {
    let live = true;
    setComparison(null);
    list.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
    if (!entry || !file) return;
    void command<FileDetail>({
      op: "folderHistoryDetail",
      folder_id: folder.id,
      id: entry.id,
      path: file.path,
    })
      .then((detail) => {
        if (live) setComparison({ file, detail });
      })
      .catch((e) => {
        if (live) setComparison({ file, error: message(e) });
      });
    return () => {
      live = false;
    };
  }, [folder.id, entry, file, retry]);
  const shown = comparison?.file === file ? comparison : null;
  const undone =
    turn?.undone || entry?.undone || (outcome && outcome.id === entry?.id);
  const reason = writing
    ? "助手正在工作，暂时只显示已记录的改动"
    : undone
      ? "已撤销"
      : entry && !entry.undoable
        ? entry.movement
          ? "未记录完整移动路径"
          : "组内有文件未保留内容副本，无法整组撤销"
        : null;
  const undo = async (reviewed: FileChange) => {
    if (inFlight.current) return false;
    if (reason || entry !== reviewed)
      throw new Error("当前改动已改变，请重新检查。");
    inFlight.current = true;
    setPending(true);
    // Once the host has written the files, a refresh failure is a separate
    // warning. Never offer to send the write a second time as a refresh.
    let committed = false;
    const warnings: string[] = [];
    try {
      const apply = async () => {
        const result = await command<{ historyWarning?: string }>({
          op: "folderHistoryUndo",
          folder_id: folder.id,
          id: reviewed.id,
        });
        committed = true;
        if (result.historyWarning) warnings.push(result.historyWarning);
      };
      try {
        if (run) await run(apply);
        else await apply();
      } catch (e) {
        if (!committed) throw e;
        warnings.push(message(e));
      }
      if (!committed) return false;
      try {
        await onChanged();
      } catch (e) {
        warnings.push(message(e));
      }
      // A successful undo adds its inverse at the top of the list. Keep
      // the reviewed record selected even if it was the implicit first row.
      setSelection({ id: reviewed.id, path: file?.path });
      setOutcome({ id: reviewed.id, warning: warnings.join("。") });
      if (turn && !warnings.length) onClose();
      else if (!warnings.length) setRefresh((n) => n + 1);
      return true;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  const title = turn ? "本轮文件改动" : "文件改动";
  const label = turn ? "本轮期间记录的文件变化，可能包含手动修改。" : "";
  return (
    <DialogFrame
      title={title}
      aria-label={title}
      className="file-history-dialog"
      width="94vw"
      maxWidth="1100px"
      closeDisabled={pending}
      onClose={onClose}
      onEscapeKeyDown={(event) => {
        if (search.current?.closeSearch()) event.preventDefault();
      }}
    >
      {outcome && (outcome.warning || entry?.id === outcome.id) && (
        <div
          role={outcome.warning ? "alert" : "status"}
          className="file-history-result"
        >
          {outcome.warning
            ? "已写入文件，记录或刷新时出错。" + outcome.warning
            : "已撤销，以下为原始记录。"}
        </div>
      )}
      {turn?.warning && (
        <div role="alert" className="file-history-result">
          {turn.warning}
        </div>
      )}
      {error || !entries?.length ? (
        <DialogBody className="file-history-empty">
          <History size={26} aria-hidden />
          <p role={error ? "alert" : "status"}>
            {error ||
              (!entries
                ? "正在读取…"
                : turn
                  ? "这组记录已不在当前工程的历史中，无法查看或撤销。"
                  : "还没有文件改动")}
          </p>
          {entries && !turn && (
            <p>在工程文件夹中改动文件后，可以在这里对照内容和撤销。</p>
          )}
        </DialogBody>
      ) : (
        <DialogBody scroll={false} className="file-history-body">
          <nav ref={list} aria-label="文件改动记录" onKeyDown={navigate}>
            {entries.map((group) => {
              const active = group === entry;
              return (
                <section key={group.id}>
                  <ActionRow
                    className="file-history-group"
                    aria-expanded={active}
                    disabled={pending}
                    tabIndex={active && !file ? 0 : -1}
                    onClick={() => setSelection({ id: group.id })}
                  >
                    {active ? (
                      <ChevronDown size={14} aria-hidden />
                    ) : (
                      <ChevronRight size={14} aria-hidden />
                    )}
                    <span>
                      <strong>{group.title}</strong>
                      <small>
                        {new Date(group.at).toLocaleString("zh-CN", {
                          month: "2-digit",
                          day: "2-digit",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}{" "}
                        ·{" "}
                        {group.undone
                          ? "已撤销"
                          : group.movement
                            ? "移动"
                            : group.files.length + " 项"}
                      </small>
                    </span>
                  </ActionRow>
                  {active &&
                    group.files.map((item) => (
                      <ActionRow
                        key={item.path}
                        className="file-history-item"
                        data-file={group.movement ? "movement" : item.kind}
                        {...fullText(item.path)}
                        tabIndex={file === item ? 0 : -1}
                        aria-pressed={file === item}
                        disabled={pending}
                        onClick={() =>
                          setSelection({ id: group.id, path: item.path })
                        }
                      >
                        <span>
                          {group.movement && item.kind !== "modified"
                            ? item.kind === "added"
                              ? "移至"
                              : "原位"
                            : kindName[item.kind]}
                        </span>
                        <PathLabel path={item.path} />
                      </ActionRow>
                    ))}
                </section>
              );
            })}
          </nav>
          <div className="file-history-detail">
            {file && <FileHeading key={file.path} path={file.path} />}
            {shown?.detail && file ? (
              <FileComparison
                path={file.path}
                detail={shown.detail}
                search={search}
              />
            ) : shown?.error ? (
              <div className="file-history-empty">
                <p role="alert">{shown.error}</p>
                <Button variant="soft" onClick={() => setRetry((n) => n + 1)}>
                  重试读取
                </Button>
              </div>
            ) : (
              <p role="status">
                {file ? "正在读取…" : "此记录没有可对照的文件内容。"}
              </p>
            )}
          </div>
        </DialogBody>
      )}
      <DialogFooter className="file-history-footer">
        <IconButton
          aria-label="刷新文件改动"
          data-tip="刷新文件改动"
          color="gray"
          variant="ghost"
          disabled={pending || (!entries && !error)}
          onClick={() => setRefresh((n) => n + 1)}
        >
          <RefreshCw size={16} />
        </IconButton>
        <span>
          {reason ||
            label ||
            (entry?.movement
              ? "撤销会移回整个文件或文件夹。"
              : entry
                ? "查看单个文件，撤销作用于整组。"
                : "")}
        </span>
        {entry && !undone && (
          <Button
            variant="soft"
            color="gray"
            disabled={pending || !!reason || !shown?.detail}
            onClick={() => setConfirm(entry)}
          >
            <Undo2 size={15} aria-hidden />
            {count(entry)}…
          </Button>
        )}
      </DialogFooter>
      {confirm && (
        <DecisionDialog
          decision={{
            title: confirm.movement
              ? "移回原处？"
              : "撤销这 " + confirm.files.length + " 项改动？",
            message: confirm.movement
              ? "将立即移动整个文件或文件夹，保留当前内容。"
              : "将立即写入工程。" +
                (turn?.warning
                  ? "记录范围不完整，请确认是否包含更早的修改。"
                  : "可能包含你或其他程序在这段时间的修改。") +
                (confirm.files.some((file) => file.kind === "added")
                  ? "移除的新增项不进回收站。"
                  : ""),
            details: <UndoScope entry={confirm} folder={folder} />,
            actions: [
              {
                label: confirm.movement ? "确认移回" : "撤销并写入",
                primary: true,
                run: () => undo(confirm),
              },
            ],
          }}
          onClose={() => setConfirm(null)}
        />
      )}
    </DialogFrame>
  );
}
