import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, ListPlus, Play, Square } from "lucide-react";
import type { ReactNode, ComponentProps } from "react";
import { DialogFrame, DialogBody } from "../shared/Dialog";
import { useWorkbench } from "../app/provider";
import { ChatEmpty } from "../conversation/ChatEmpty";
import type { Quotation } from "../conversation/references";
import { CodexStatus, type Discovery } from "./Navigation";
import { ModelControls } from "./ModelControls";
import { isDraft } from "../conversation/store";
import { useExecution } from "./Execution";
import { invoke } from "@tauri-apps/api/core";
import { useConversation } from "../app/hooks";
import type { Projection, QueuedMessage } from "../conversation/store";
import { ReviewClose } from "../shell/ReviewClose";
import { pasteThread } from "./link";
import { useReply, useTranscript, type CodexMessage } from "./transcript";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { CopyButton, FollowLatest } from "../conversation/ConversationContent";
import { Button, IconButton, MessageComposer } from "../design/ui";
import { Queue, useQueue } from "./Queue";
import { useMaterials } from "./Selection";
import { isComposing } from "../shared/shortcuts";
import { useAutoSize } from "../shared/useAutoSize";
import { LocationLink, locationUrl } from "../conversation/LocationLink";
import { quotation } from "../editor/publishReference";
import "./Panel.css";

// Keep external URLs, images and form controls inert. A location can
// only be opened through the workbench's in-memory registry.
function Answer({ text }: { text: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      disallowedElements={["img", "input"]}
      unwrapDisallowed
      urlTransform={(url) => (locationUrl(url) ? url : "")}
      components={{
        a: ({ href, children }) =>
          href ? (
            <LocationLink key={href} url={href}>
              {children}
            </LocationLink>
          ) : (
            <>{children}</>
          ),
      }}
    >
      {text}
    </Markdown>
  );
}

function Pictures({ images }: { images: string[] }) {
  const [open, setOpen] = useState<string>();
  return (
    <div className="codex-pictures">
      {images.map((image, i) => (
        <button
          key={i}
          type="button"
          aria-label={"查看附图 " + (i + 1)}
          onClick={() => setOpen(image)}
        >
          <img alt="" src={image} />
        </button>
      ))}
      {open && (
        <DialogFrame
          title="附图"
          aria-label="附图"
          closeLabel="关闭附图"
          className="reference-preview"
          maxWidth="850px"
          maxHeight="88dvh"
          onClose={() => setOpen(undefined)}
        >
          <DialogBody>
            <img alt="消息附图" src={open} />
          </DialogBody>
        </DialogFrame>
      )}
    </div>
  );
}

// Match only complete, canonical quotations. This changes presentation
// alone: the copy action still carries the original cross-app reference.
function references(text: string) {
  const nodes: ReactNode[] = [];
  let from = 0;
  for (const match of text.matchAll(/〔([^〔〕]+) · VL#([0-9a-f]{12})〕/g)) {
    if (match[0] !== quotation(match[1], match[2])) continue;
    nodes.push(
      text.slice(from, match.index),
      <span className="codex-quotation" key={match.index}>
        {match[1]}
      </span>,
    );
    from = match.index + match[0].length;
  }
  return from ? [...nodes, text.slice(from)] : text;
}

// Keep attached document bodies available without expanding a pasted
// text file into hundreds of lines in the middle of the conversation.
function userText(text: string) {
  const parts = text.split(/^〔附件 · ([^〔〕\n]+)〕$/m);
  if (parts.length === 1) return references(text);
  const nodes: ReactNode[] = [references(parts[0].trimEnd())];
  for (let i = 1; i < parts.length; i += 2) {
    const label = parts[i];
    const body = parts[i + 1].trim();
    nodes.push(
      body ? (
        <details className="codex-material" key={i}>
          <summary>{label}</summary>
          <div>{references(body)}</div>
        </details>
      ) : (
        <div key={i} className="codex-quotation">
          {label}
        </div>
      ),
    );
  }
  return nodes;
}

const Message = memo(function Message({
  id,
  role,
  text,
  images,
}: CodexMessage) {
  const [copyError, setCopyError] = useState(false);
  return (
    <article
      data-message={id}
      className={"message " + role}
      aria-label={role === "user" ? "我" : "Codex"}
    >
      {!!images?.length && <Pictures images={images} />}
      {role === "assistant" ? <Answer text={text} /> : userText(text)}
      {navigator.clipboard && (
        <div
          className="message-actions"
          onClickCapture={() => setCopyError(false)}
        >
          {copyError && <span role="alert">复制失败</span>}
          <CopyButton text={text} onError={() => setCopyError(true)} />
        </div>
      )}
    </article>
  );
});

export function CodexPanel({
  thread,
  discovery,
  visible,
  picker,
  newButton,
  empty,
  settingsButton,
  setup,
  quote,
  take,
  referenceDrop,
}: {
  discovery: Discovery;
  picker: ReactNode;
  newButton: ReactNode;
  empty: Omit<
    ComponentProps<typeof ChatEmpty>,
    "children" | "first" | "onSuggest"
  >;
  settingsButton: ReactNode;
  setup: ReactNode;
  quote: Quotation | null;
  take: (id: string) => void;
  referenceDrop: boolean;
  thread: Projection;
  visible: boolean;
}) {
  const { scope, link, draft, submitting, materials = [] } = thread;
  const blank = isDraft(thread);
  const ready = discovery.status === "ready";
  const readable = ready || discovery.status === "login";
  const { conversation: store, files } = useWorkbench().stores;
  const {
    available,
    images,
    chips,
    actions,
    attach,
    addFile,
    addCopied,
    hovering,
  } = useMaterials(thread, visible, quote, take);
  const update = useConversation((s) => s.updateProjection);
  const show = useConversation((s) => s.showProjection);
  const { page, error, loadingOlder, refresh, older } = useTranscript(
    link,
    visible && !blank && readable,
  );
  const execution = useExecution(blank ? "" : link, visible, refresh, scope);

  const reply = useReply(
    link,
    visible && readable ? (execution.stream ?? undefined) : undefined,
    page,
    refresh,
  );
  const queue = useQueue(thread, visible && !blank && !error ? page : null);
  const head = thread.queue?.[0];
  const waitingHere =
    !!head &&
    ready &&
    execution.canResume &&
    !queue.readError &&
    !queue.unsupported;
  const openByQueue = !waitingHere && queue.waiting && execution.idleHere;
  const input = useRef<HTMLTextAreaElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);

  useAutoSize(input, draft);
  useEffect(() => {
    if (!visible || !quote) return;
    input.current?.focus({ preventScroll: true });
  }, [visible, quote?.id]);

  useEffect(() => {
    if (page?.title && page.title !== thread.title)
      update(scope, link, () => ({ title: page.title }));
  }, [scope, link, page?.title, thread.title, update]);

  function latest() {
    following.current = true;
    setAway(false);
    if (feed.current) feed.current.scrollTop = feed.current.scrollHeight;
  }
  useLayoutEffect(() => {
    const node = feed.current;
    if (!visible) return;
    input.current?.focus({ preventScroll: true });
    if (!node) return;
    const follow = () => {
      if (following.current) node.scrollTop = node.scrollHeight;
    };
    follow();
    const resize = new ResizeObserver(follow);
    resize.observe(node);
    resize.observe(node.firstElementChild!);
    return () => resize.disconnect();
  }, [visible]);

  const first = page?.messages[0]?.id;
  const anchor = useRef<{ id: string; top: number } | null>(null);
  useLayoutEffect(() => {
    const held = anchor.current;
    const node = feed.current;
    if (!held || !node || loadingOlder) return;
    anchor.current = null;
    const article = Array.from(node.querySelectorAll("article")).find(
      (item) => item.dataset.message === held.id,
    );
    if (article)
      node.scrollTop += article.getBoundingClientRect().top - held.top;
  }, [first, loadingOlder]);

  const queued = execution.running || !!thread.queue?.length;
  const text = [
    draft.trim(),
    ...materials.filter((m) => m.live).map((m) => m.text),
    ...materials
      .filter((m) => !m.live)
      .map((m) =>
        [quotation("附件 · " + m.label, null), m.text]
          .filter(Boolean)
          .join("\n"),
      ),
  ]
    .filter(Boolean)
    .join("\n");
  // A queued item isn't an active turn. Only the local writer can be stopped.
  const showStop = execution.running && (!text || execution.stopping);
  const showResume = waitingHere && !text && !materials.length;
  const sendable =
    !execution.stopping &&
    ready &&
    !discovery.pending &&
    (blank || !!page) &&
    !error &&
    !submitting &&
    !thread.attaching &&
    !quote &&
    !thread.pendingChange &&
    available &&
    !!text &&
    text.length <= 12000;
  const inFlight = useRef(false);
  const resumable =
    showResume &&
    !thread.edit &&
    !thread.pendingChange &&
    !submitting &&
    !thread.attaching &&
    !discovery.pending &&
    !error;
  async function resume() {
    if (!head || !resumable || inFlight.current) return;
    inFlight.current = true;
    update(scope, link, () => ({ pendingChange: head.id, queueError: "" }));
    try {
      await invoke("codex_queue_start", { scope, link, id: head.id });
      latest();
    } catch (err) {
      update(scope, link, () => ({ queueError: String(err) }));
    } finally {
      inFlight.current = false;
      update(scope, link, () => ({ pendingChange: undefined }));
      execution.refresh();
      queue.refresh();
    }
  }
  async function send() {
    if (!sendable || inFlight.current) return;
    inFlight.current = true;
    latest();
    input.current?.focus();
    update(scope, link, () => ({ submitting: true, error: "" }));
    let target = link;
    try {
      if (blank) {
        const created = await invoke<{ link: string; issue: string | null }>(
          "codex_thread_create",
          { scope, text, settings: thread.choice?.next },
        );
        target = created.link;
        if (created.issue) throw created.issue;
        // The workspace can be closed while starting Codex. Opening another
        // chat should not cancel an explicit send or steal focus on receipt.
        if (
          !store
            .getState()
            .projections.some((t) => t.scope === scope && t.link === link)
        )
          return;
      }
      const item = await invoke<QueuedMessage & { historyIssue?: string }>(
        "codex_thread_queue",
        {
          link: target,
          change: blank ? undefined : thread.choice,
          scope,
          text,
          ...(images.length ? { images } : {}),
        },
      );
      update(scope, link, (current) => ({
        draft: current.draft === draft ? "" : current.draft,
        error: item.historyIssue,
        submitting: false,
        materials: undefined,
        choice: undefined,
        queue: [...(current.queue || []).filter((q) => q.id !== item.id), item],
      }));
      if (!blank) execution.refresh();
    } catch (err) {
      update(scope, link, () => ({ submitting: false, error: String(err) }));
    } finally {
      inFlight.current = false;
      // Even a lost queue receipt belongs to the newly created conversation.
      // Keep the draft there for inspection without submitting it again.
      if (target !== link)
        store
          .getState()
          .bindProjection(
            scope,
            link,
            target,
            draft.trim().split("\n")[0]?.slice(0, 48) ||
              materials[0]?.label ||
              "Codex",
          );
    }
  }

  const composer = (
    <div
      className="ui-message-composer composer local-composer"
      data-reference-drop={hovering || referenceDrop || undefined}
    >
      {chips}
      {text.length > 12000 && (
        <span role="alert" className="codex-error">
          消息和附件文字超出 {text.length - 12000} 字，请缩短内容或移除附件。
        </span>
      )}
      <textarea
        ref={input}
        className="ui-message-composer-input composer-input"
        aria-label="发给 Codex"
        placeholder={
          waitingHere
            ? "添加到队列…"
            : queued
              ? "回答结束后发送…"
              : blank
                ? "想搭什么，或遇到了什么问题？"
                : "继续这段对话…"
        }
        value={draft}
        readOnly={submitting}
        onPaste={(event) => {
          if (event.clipboardData.files.length && !submitting) {
            event.preventDefault();
            for (const f of Array.from(event.clipboardData.files))
              void addFile(f);
            return;
          }
          const copied = files.getState().copiedFile;
          if (
            !submitting &&
            copied &&
            copied.folderId === scope &&
            copied.text === event.clipboardData.getData("text/plain")
          ) {
            event.preventDefault();
            void addCopied(copied.path);
            return;
          }
          if (!materials.length && !thread.attaching)
            pasteThread(event, (next) => show(scope, next));
        }}
        onChange={(event) => {
          const value = event.currentTarget.value;
          update(scope, link, () => ({ draft: value, error: "" }));
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || isComposing(event.nativeEvent)) return;
          if (event.key === "Escape" && execution.stop) {
            event.preventDefault();
            if (!event.repeat) execution.stop();
            return;
          }
          if (event.key !== "Enter" || event.shiftKey) return;
          event.preventDefault();
          if (!event.repeat) void send();
        }}
      />

      <MessageComposer.Actions>
        {ready && (
          <ModelControls
            composer={input}
            thread={thread}
            recorded={page?.settings}
            visible={visible}
            open={execution.open}
            idle={!!page && execution.idleHere}
          />
        )}
        {blank && !ready && setup}
        {ready && actions}
        <IconButton
          type="button"
          variant="solid"
          radius="full"
          className={showStop ? "composer-stop" : "composer-send"}
          aria-label={
            showStop
              ? "停止回答"
              : showResume
                ? "继续发送"
                : queued
                  ? "排到下一条"
                  : "发送"
          }
          data-tip={
            showStop
              ? execution.stopping
                ? "正在停止…"
                : "停止回答"
              : showResume
                ? "继续发送待发消息"
                : waitingHere
                  ? "添加到队列"
                  : execution.stop
                    ? "回答结束后发送，按 Esc 可停止当前回答"
                    : queued
                      ? "回答结束后发送"
                      : "发送"
          }
          data-tip-key={showStop ? "Esc" : showResume ? undefined : "Enter"}
          disabled={
            showStop ? !execution.stop : showResume ? !resumable : !sendable
          }
          onClick={
            showStop
              ? execution.stop
              : showResume
                ? () => void resume()
                : () => void send()
          }
        >
          {showStop ? (
            <Square size={16} />
          ) : showResume ? (
            <Play size={16} fill="currentColor" />
          ) : queued ? (
            <ListPlus size={18} />
          ) : (
            <ArrowUp size={18} strokeWidth={2.2} />
          )}
        </IconButton>
      </MessageComposer.Actions>
    </div>
  );
  const issue = thread.error && (
    <div className="codex-error" role="alert">
      {thread.error}
    </div>
  );
  const header = (
    <header className="chat-header">
      {picker}
      {newButton}
      {!blank && !openByQueue && execution.openButton()}
      {settingsButton}
      {visible && <ReviewClose />}
    </header>
  );
  if (blank)
    return (
      <section
        className="chat codex-panel"
        data-reference-drop={visible && !submitting ? "" : undefined}
        data-image-drop={visible && !submitting ? "" : undefined}
        aria-label="Codex"
        style={{ display: visible ? undefined : "none" }}
      >
        {header}
        <ChatEmpty
          first
          {...empty}
          onSuggest={(prompt) => {
            if (submitting || thread.attaching) return;
            if (empty.circuit === "existing") {
              attach(prompt, !empty.selected);
              input.current?.focus();
              return;
            }
            update(scope, link, () => ({
              draft: draft ? draft + "\n" + prompt : prompt,
              error: "",
            }));
            input.current?.focus();
          }}
        >
          {composer}
          <CodexStatus discovery={discovery} />
          {issue}
        </ChatEmpty>
      </section>
    );
  return (
    <section
      className="chat codex-panel"
      data-reference-drop={visible && !submitting ? "" : undefined}
      data-image-drop={visible && !submitting ? "" : undefined}
      aria-label="Codex"
      style={{ display: visible ? undefined : "none" }}
    >
      {header}
      <div
        className="messages codex-feed"
        ref={feed}
        tabIndex={0}
        aria-label="Codex 对话"
        onScroll={({ currentTarget: node }) => {
          if (!node.clientHeight) return;
          const scrolled =
            node.scrollHeight - node.scrollTop - node.clientHeight > 24;
          following.current = !scrolled;
          setAway(scrolled);
        }}
      >
        <div>
          {page?.nextCursor && (
            <Button
              variant="ghost"
              color="gray"
              disabled={loadingOlder}
              onClick={() => {
                const article = feed.current?.querySelector("article");
                if (article && first)
                  anchor.current = {
                    id: first,
                    top: article.getBoundingClientRect().top,
                  };
                following.current = false;
                older();
              }}
            >
              {loadingOlder ? "读取中…" : "查看更早的消息"}
            </Button>
          )}
          {readable && !page && !reply && !error && (
            <div className="codex-progress" role="status">
              正在读取对话…
            </div>
          )}

          {page?.messages.map((message) => (
            <Message key={message.id} {...message} />
          ))}
          {reply && <Message key={reply.id} {...reply} />}
        </div>
      </div>
      {away && <FollowLatest onClick={latest} />}
      {readable && error && (
        <div className="codex-error" role="alert">
          <span>{error}</span>
          <Button color="gray" variant="ghost" onClick={refresh}>
            重新读取
          </Button>
        </div>
      )}
      <CodexStatus discovery={discovery} />
      {execution.feedback}
      <Queue
        thread={thread}
        status={queue}
        waitingHere={waitingHere}
        open={openByQueue && execution.openButton(true)}
      />
      {issue}
      {composer}
    </section>
  );
}
