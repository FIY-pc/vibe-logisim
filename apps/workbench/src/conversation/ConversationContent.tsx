import { ActionRow, Button, IconButton, Text } from "../design/ui";
import type { ReferenceContext } from "./conversationReferences";
import type { ReferenceSummary } from "./references";
import type { TurnChange } from "./Turn";
import { Children, isValidElement, useEffect, useRef, useState } from "react";
import { Callout, Checkbox, Flex, Link, Popover } from "@radix-ui/themes";
import { Command } from "cmdk";
import { CommandButton, CommandSearch } from "../shared/command";
import { preventComposingDismiss } from "../shared/shortcuts";
import Markdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowDown,
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  MessagesSquare,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useThreadList, useWorkspaceThreads } from "../codex/Navigation";
import { pasteThread } from "../codex/link";
import { LocationLink, locationUrl } from "./LocationLink";
import { desktop } from "../shared/transport";
import { keepKeys, usePortalContainer } from "../shared/layer";
import { fullText } from "../shared/Tooltips";

export interface Message {
  id: string;
  itemId?: string;
  type: string;
  text?: string;
  phase?: string;
  label?: string;
  detail?: string | null;
  status?: string;
  kind?: string;
  resultStatus?: string | null;
  activityKey?: string;
  workspaceKey?: string;
  conversationId?: string;
  toolOutput?: {
    type?: string;
    target?: string;
    input?: Record<string, unknown>;
    text?: string;
    exitCode?: number | null;
    truncated?: boolean;
    outputArtifacts?: {
      id: string;
      path: string;
      bytes: number;
      mimeType: string;
    }[];
  } | null;
  context?: ReferenceContext & {
    documentId?: string | null;
    documentName?: string;
    selection?: string[];
    references?: ReferenceSummary[];
  };
  canEdit?: boolean;
  /** Turn records: when the turn started, how long it took, why it ended and
   * file changes recorded during the turn. */
  startedAt?: number;
  elapsedMs?: number;
  error?: string | null;
  recovery?: "settings" | "model" | "continue" | "retry" | "review";
  retryOf?: string;
  stoppedByUser?: boolean;
  change?: TurnChange;
  fileHistoryWarning?: string;
}
export function mergeActivity(previous: Message, next: Message): Message {
  // A transport completion must not erase a tool's failed/unknown result.
  if (previous.resultStatus && !next.resultStatus) return previous;
  if (
    previous.status &&
    previous.status !== "running" &&
    next.status === "running"
  )
    return previous;
  return {
    ...previous,
    ...next,
    detail: next.detail ?? previous.detail,
    toolOutput: next.toolOutput ?? previous.toolOutput,
  };
}
export function CopyButton({
  text,
  label = "复制消息",
  onError,
}: {
  text: string;
  label?: string;
  onError: (error: unknown) => void;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <IconButton
      variant="ghost"
      color="gray"
      type="button"
      aria-label={copied ? "已复制" : label}
      data-tip={copied ? "已复制" : label}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1400);
          })
          .catch(onError);
      }}
    >
      {copied ? <Check size={16} /> : <Copy size={16} />}
    </IconButton>
  );
}
export function ChatMarkdown({
  text,
  onError,
  onFollowReference,
}: {
  text: string;
  onError: (error: unknown) => void;
  onFollowReference?: (href: string) => void;
}) {
  const reference = (href: string) =>
    /^(?:circuit:\/\/object\?|workspace:\/\/|\.\/)/i.test(href) ||
    /^[^:/?#\\\s]+(?:\/[^:/?#\\\s]+)*$/.test(href);
  const link = (href: string | undefined, children: React.ReactNode) => {
    if (!href) return <>{children}</>;
    if (reference(href))
      return onFollowReference ? (
        <Link asChild>
          <button
            type="button"
            className="message-reference"
            onClick={() => onFollowReference(href)}
          >
            {children}
          </button>
        </Link>
      ) : (
        <>{children}</>
      );
    if (!/^https?:\/\//i.test(href)) return <>{children}</>;
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(event) => {
          if (desktop()) {
            event.preventDefault();
            void openUrl(href).catch(onError);
          }
        }}
      >
        {children}
      </a>
    );
  };
  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      urlTransform={(value) =>
        reference(value) ? value : defaultUrlTransform(value)
      }
      components={{
        a: ({ href, children }) =>
          href && locationUrl(href) ? (
            <LocationLink key={href} url={href}>
              {children}
            </LocationLink>
          ) : (
            link(href, children)
          ),
        img: ({ alt, src }) =>
          src && locationUrl(src) ? alt || "图片" : link(src, alt || "图片"),
        pre: ({ children }) => {
          const code = Children.toArray(children).find(isValidElement);
          const props = code?.props as
            { children?: string; className?: string } | undefined;
          const value = String(props?.children ?? "").replace(/\n$/, "");
          const language = /language-(\S+)/.exec(props?.className || "")?.[1];
          return (
            <section className="chat-code">
              <div className="chat-code-actions">
                <Text kind="meta" color="gray">
                  {language || "代码"}
                </Text>
                <CopyButton text={value} label="复制代码" onError={onError} />
              </div>
              <pre>{children}</pre>
            </section>
          );
        },
        table: ({ children }) => (
          <div
            className="chat-table"
            tabIndex={0}
            aria-label="回答中的表格，可横向滚动"
          >
            <table>{children}</table>
          </div>
        ),
      }}
    >
      {text}
    </Markdown>
  );
}
export interface ConversationSummary {
  id: string;
  title: string;
  archived: boolean;
  customTitle?: boolean;
  preview?: string;
  updatedAt?: string | number;
}
type HistoryItem = {
  id: string;
  title: string;
  source?: string;
  preview?: string;
  draft?: string;
  codex?: boolean;
  updated?: number;
};

function when(updated: number) {
  const date = new Date(updated);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString("zh-CN");
}

/** The conversation switcher: a searchable list under the active title. Arrow
 * keys move through the list while typing in the search field, Enter opens
 * the highlighted conversation, Escape closes. Archived conversations are
 * listed on their own and choosing one restores it. */
export function ConversationPicker({
  scope,
  threads = [],
  title,
  catalog,
  onThread,
  conversations,
  active,
  disabled,
  onSelect,
  onRestore,
  onExport,
}: {
  scope?: string;
  threads?: { link: string; title: string; source: string; draft?: string }[];
  title?: string;
  catalog?: boolean;
  onThread?: (link: string) => void;
  conversations: (ConversationSummary & { source?: string; draft?: string })[];
  active: string | null;
  disabled: boolean;
  onSelect: (id: string) => void | Promise<void>;
  onRestore: (id: string) => void | Promise<void>;
  onExport?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const [external, setExternal] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [anchor, container] = usePortalContainer<HTMLDivElement>();
  const searchInput = useRef<HTMLInputElement>(null);
  const heading =
    title ||
    conversations.find((item) => item.id === active)?.title ||
    "新对话";
  const switchable =
    open ||
    conversations.some((item) => item.id !== active) ||
    (onThread && (catalog || threads.some((item) => item.link !== active)));
  const hasArchive = conversations.some((item) => item.archived);
  const query = search.trim();
  const canBrowse = Boolean(open && !archived && catalog && onThread);
  const browsing = canBrowse && external;
  const project = useWorkspaceThreads(
    canBrowse && scope !== "global" ? scope : undefined,
  );
  const library = useThreadList(browsing ? query : undefined);
  const index = browsing ? library : project;
  const emptyProject =
    canBrowse &&
    !browsing &&
    !search &&
    !hasArchive &&
    !conversations.length &&
    !threads.length &&
    !project.threads.length;
  useEffect(() => {
    if (!canBrowse) setExternal(false);
  }, [canBrowse]);
  useEffect(() => {
    if (open && !emptyProject)
      searchInput.current?.focus({ preventScroll: true });
  }, [open, browsing, emptyProject]);
  const term = query.toLocaleLowerCase();
  const matches = (...values: (string | undefined)[]) =>
    !term || values.some((text) => text?.toLocaleLowerCase().includes(term));
  const rows: HistoryItem[] = (open && !browsing ? conversations : [])
    .filter(
      (c) =>
        c.archived === archived &&
        matches(c.title, c.preview, c.draft, c.source),
    )
    .map((c) => ({
      ...c,
      source: archived ? "恢复并打开" : c.source,
      updated: c.updatedAt ? new Date(c.updatedAt).getTime() : undefined,
    }));
  if (open && !archived && onThread) {
    // Keep drafts and open conversations reachable before Codex responds.
    // A row returned by its index can also be an already open projection.
    const linked = new Map(threads.map((t) => [t.link, t]));
    for (const item of index.threads) {
      const opened = linked.get(item.link);
      linked.delete(item.link);
      if (
        !browsing &&
        !matches(item.title, opened?.draft, opened?.source || "Codex")
      )
        continue;
      rows.push({
        id: item.link,
        title: item.title,
        source: opened?.source || "Codex",
        draft: opened?.draft,
        codex: true,
        updated: item.updatedAt * 1000,
      });
    }
    if (!browsing)
      for (const item of linked.values()) {
        if (matches(item.title, item.draft, item.source))
          rows.push({ ...item, id: item.link, codex: true });
      }
  }
  // Put unfinished work and the current conversation ahead of recent history.
  const rank = (item: HistoryItem) =>
    item.id === active ? 3 : item.draft ? 2 : !item.updated ? 1 : 0;
  rows.sort((a, b) => rank(b) - rank(a) || (b.updated || 0) - (a.updated || 0));
  const names = new Map<string, number>();
  for (const item of rows)
    names.set(item.title, (names.get(item.title) || 0) + 1);

  const close = () => {
    setOpen(false);
    setSearch("");
    setArchived(false);
    setExternal(false);
    setError("");
  };
  const loadMore = () => {
    searchInput.current?.focus({ preventScroll: true });
    index.more?.();
  };
  const selectThread = (link: string) => {
    if (working) return;
    close();
    onThread?.(link);
  };
  const choose = async (item: HistoryItem) => {
    if (item.codex) return selectThread(item.id);
    if (disabled || working) return;
    setWorking(true);
    setError("");
    try {
      await (archived ? onRestore(item.id) : onSelect(item.id));
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setWorking(false);
    }
  };
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (working) return;
        if (!next) return close();
        setOpen(true);
        setArchived(
          hasArchive &&
            !catalog &&
            !threads.length &&
            !conversations.some((item) => !item.archived),
        );
      }}
    >
      <Popover.Anchor virtualRef={anchor} />
      <div ref={anchor} className="conversation-heading">
        {switchable ? (
          <Popover.Trigger>
            <Button
              variant="ghost"
              color="gray"
              className="conversation-picker"
              disabled={working}
              aria-label={scope && onThread ? "切换对话" : `会话：${heading}`}
              {...fullText(heading)}
            >
              <span>{heading}</span>
              <ChevronDown size={16} aria-hidden="true" />
            </Button>
          </Popover.Trigger>
        ) : (
          <div className="conversation-picker" {...fullText(heading)}>
            <span>{heading}</span>
          </div>
        )}
      </div>
      <Popover.Content
        container={container}
        className="conversation-popover"
        width="360px"
        size="1"
        align="start"
        data-empty-project={emptyProject || undefined}
        aria-label="选择对话"
        aria-busy={working}
        onCloseAutoFocus={(event) => {
          // A successful switch has already focused its composer.
          if (document.activeElement?.matches("textarea.composer-input"))
            event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          if (searchInput.current) {
            event.preventDefault();
            searchInput.current.focus();
          }
        }}
        onKeyDown={keepKeys}
        onEscapeKeyDown={(event) => {
          preventComposingDismiss(event);
          if (working) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (working) event.preventDefault();
        }}
      >
        <Command
          label="选择对话"
          loop
          shouldFilter={false}
          key={browsing ? "codex" : "project"}
        >
          {!emptyProject && (
            <Flex align="center" gap="2" className="history-search">
              {browsing && (
                <IconButton
                  variant="ghost"
                  className="history-back"
                  aria-label="返回工程对话"
                  onKeyDown={keepKeys}
                  onClick={() => setExternal(false)}
                >
                  <ArrowLeft size={16} />
                </IconButton>
              )}
              <CommandSearch
                value={search}
                onValueChange={setSearch}
                inputRef={searchInput}
                aria-label="查找对话"
                placeholder={browsing ? "查找 Codex 对话" : "查找对话"}
                onPaste={(event) => {
                  if (onThread && !archived) pasteThread(event, selectThread);
                }}
                spellCheck={false}
                disabled={working}
              />
            </Flex>
          )}
          {hasArchive && !browsing && (
            <Text
              as="label"
              className="conversation-archive"
              onKeyDown={keepKeys}
            >
              <Flex align="center" gap="2" mt="3">
                <Checkbox
                  checked={archived}
                  disabled={working}
                  onCheckedChange={(value) => {
                    setArchived(value === true);
                    searchInput.current?.focus();
                  }}
                />
                已归档
              </Flex>
            </Text>
          )}
          <Command.List
            className="command-list conversation-list"
            label={archived ? "已归档的对话" : "对话"}
          >
            {rows.map((item) => {
              const unavailable = working || (!item.codex && disabled);
              const preview =
                item.preview && item.preview !== item.title
                  ? item.preview
                  : item.updated && names.get(item.title)! > 1
                    ? when(item.updated)
                    : undefined;
              return (
                <Command.Item
                  asChild
                  key={item.id}
                  value={item.id}
                  disabled={unavailable}
                  onSelect={() => void choose(item)}
                >
                  <CommandButton
                    variant="ghost"
                    color="gray"
                    disabled={unavailable}
                    aria-current={item.id === active || undefined}
                    data-local-conversation={item.codex ? undefined : ""}
                    data-codex-conversation={item.codex ? "" : undefined}
                  >
                    <Flex direction="column" gap="1" minWidth="0" width="100%">
                      <Flex align="center" justify="between" gap="2">
                        <Text
                          className="conversation-title"
                          weight="medium"
                          {...fullText(item.title)}
                        >
                          {item.title}
                        </Text>
                        {item.source && (
                          <Text
                            className="conversation-source"
                            kind="meta"
                            color="gray"
                          >
                            {item.source}
                          </Text>
                        )}
                        {item.id === active && (
                          <Check size={16} aria-label="当前对话" />
                        )}
                      </Flex>
                      {preview && (
                        <Text kind="meta" color="gray" truncate>
                          {preview}
                        </Text>
                      )}
                    </Flex>
                  </CommandButton>
                </Command.Item>
              );
            })}
            {index.busy ? (
              <div className="codex-progress" role="status">
                正在查找…
              </div>
            ) : index.error ? (
              <div className="codex-error" role="alert">
                <span>{index.error}</span>
                <Button
                  variant="ghost"
                  color="gray"
                  onKeyDown={keepKeys}
                  onClick={loadMore}
                >
                  重试
                </Button>
              </div>
            ) : index.more ? (
              <Button
                className="history-more"
                variant="ghost"
                color="gray"
                onKeyDown={keepKeys}
                onClick={loadMore}
              >
                查看更多
              </Button>
            ) : emptyProject ? null : (
              <Command.Empty>
                <Text color="gray">
                  {query
                    ? "没有匹配的对话"
                    : archived
                      ? "没有已归档的对话"
                      : "暂无对话"}
                </Text>
              </Command.Empty>
            )}
          </Command.List>
        </Command>
        {canBrowse && !browsing && (
          <div className="history-source">
            <ActionRow
              className="history-external"
              disabled={working}
              onClick={() => setExternal(true)}
            >
              <MessagesSquare size={16} aria-hidden="true" />
              <span>
                {query ? `在 Codex 中查找「${query}」` : "从 Codex 打开对话…"}
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </ActionRow>
          </div>
        )}
        {onExport && !onThread && (
          <Button
            variant="ghost"
            color="gray"
            mt="3"
            onClick={() => {
              close();
              onExport();
            }}
          >
            导出会话…
          </Button>
        )}
        {error && (
          <Callout.Root role="alert" color="red" mt="3">
            <Callout.Text>{error}</Callout.Text>
          </Callout.Root>
        )}
      </Popover.Content>
    </Popover.Root>
  );
}
export function FollowLatest({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="soft"
      color="gray"
      radius="full"
      className="follow-latest"
      onClick={onClick}
    >
      <ArrowDown size={16} />
      回到底部
    </Button>
  );
}
