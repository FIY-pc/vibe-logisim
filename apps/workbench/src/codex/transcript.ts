import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { CodexChoice } from "../conversation/store";
import { Channel, invoke } from "@tauri-apps/api/core";

export type CodexPicture =
  | string
  | null
  | {
      turnId: string;
      itemId: string;
      index: number;
      sourceKey?: string;
    };

export type CodexMessage = {
  id: string;
  turnId?: string;
  commentary?: boolean;
  role: "user" | "assistant" | "notice";
  text: string;
  images?: CodexPicture[];
};

type Transcript = {
  settings?: CodexChoice | null;
  title: string;
  messages: CodexMessage[];
  nextCursor?: string | null;
};

// A fresh tail supersedes its previous version, including edits to the last
// answer. Never join two disjoint pages and silently omit the gap.
function merge(previous: Transcript | null, page: Transcript, older: boolean) {
  if (!previous) return page;
  if (older) {
    const ids = new Set(previous.messages.map((item) => item.id));
    return {
      ...previous,
      nextCursor: page.nextCursor,
      messages: [
        ...page.messages.filter((item) => !ids.has(item.id)),
        ...previous.messages,
      ],
    };
  }
  const overlap = previous.messages.findIndex(
    (item) => item.id === page.messages[0]?.id,
  );
  if (!page.nextCursor || overlap <= 0) return page;
  return {
    ...page,
    nextCursor: previous.nextCursor,
    messages: [...previous.messages.slice(0, overlap), ...page.messages],
  };
}

// The caller keys this component by workspace and link. Reading an existing
// transcript conveys no reliable information about execution or approvals.
export function useTranscript(link: string, visible: boolean) {
  const [page, setPage] = useState<Transcript | null>(null);
  const latest = useRef<Transcript | null>(null);
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const request = useRef<(cursor?: string) => void>(() => {});
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let pending = false;
    let refreshAfter = false;
    let olderAfter = false;
    let timer: ReturnType<typeof setTimeout>;
    const fetchPage = (cursor?: string) =>
      invoke<Transcript>("codex_thread_read", { link, cursor });
    async function read(cursor?: string) {
      if (disposed || document.visibilityState === "hidden") return;
      if (pending) {
        if (cursor) {
          olderAfter = true;
          setLoadingOlder(true);
        } else refreshAfter = true;
        return;
      }
      clearTimeout(timer);
      pending = true;
      if (cursor) setLoadingOlder(true);
      let success = false;
      try {
        const previous = latest.current;
        let result = await fetchPage(cursor);
        if (disposed) return;
        // Large inline histories can arrive one turn at a time. Look back
        // one adjacent page to reconnect a new turn to the visible history.
        // Never stitch across an unknown gap or chase an unbounded cursor.
        if (
          !cursor &&
          previous?.messages.length &&
          result.nextCursor &&
          !previous.messages.some((m) => m.id === result.messages[0]?.id)
        ) {
          const adjacent = await fetchPage(result.nextCursor).catch(() => null);
          if (adjacent) result = merge(result, adjacent, true);
        }
        if (disposed) return;
        latest.current = merge(previous, result, !!cursor);
        setPage(latest.current);
        setError("");
        success = true;
      } catch (err) {
        if (!disposed) setError(String(err));
      } finally {
        pending = false;
        if (!disposed) {
          setLoadingOlder(false);
          const older = olderAfter && latest.current?.nextCursor;
          olderAfter = false;
          if (older) {
            void read(older);
          } else if (refreshAfter) {
            refreshAfter = false;
            void read();
          } else if (success) timer = setTimeout(read, 2400);
        }
      }
    }
    request.current = read;
    const refresh = () => void read();
    refresh();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [link, visible]);
  return {
    page,
    error,
    loadingOlder,
    refresh: () => request.current(),
    older: () => {
      if (page?.nextCursor) request.current(page.nextCursor);
    },
  };
}

type Paragraph = {
  turnId: string;
  id: string;
  text: string;
  commentary?: boolean;
};

type Update =
  | ({ type: "start" | "complete" } & Paragraph)
  | { type: "replay"; completed: Paragraph[]; current: Paragraph | null }
  | { type: "append"; id: string; delta: string }
  | { type: "clear" };

function assistant({ id, turnId, text, commentary }: Paragraph): CodexMessage {
  return { id, turnId, text, commentary, role: "assistant" };
}

// History may already contain a later message or even the next queued
// question. Insert missing items before their next neighbour, within their
// own turn. A matching history item always supplies the authoritative text.
function withReplies(history: CodexMessage[], replies: CodexMessage[]) {
  if (!replies.length) return history;
  const positions = new Map<string, number>();
  const ends = new Map<string, number>();
  history.forEach(({ id, turnId }, i) => {
    positions.set(id, i);
    if (turnId) ends.set(turnId, i + 1);
  });
  const messages = history.slice();
  let before = history.length;
  for (let i = replies.length - 1; i >= 0; i--) {
    const reply = replies[i];
    const at = positions.get(reply.id);
    if (at !== undefined) {
      before = at;
    } else if (reply.text.trim()) {
      if (reply.turnId)
        before = Math.min(before, ends.get(reply.turnId) ?? before);
      messages.splice(before, 0, reply);
    }
  }
  return messages;
}

// Only the unfinished item belongs to the stream. Keep completed messages
// until a history read acknowledges them, including after the writer exits.
// The queue and pagination continue to see only the durable page.
export function useMessages(
  link: string,
  stream: string | undefined,
  page: Transcript | null,
  refresh: () => void,
) {
  const [completed, setCompleted] = useState<CodexMessage[]>([]);
  const [partial, setPartial] = useState<{
    stream: string;
    message: CodexMessage;
  } | null>(null);
  useEffect(() => {
    if (!page || !completed.length) return;
    const ids = new Set(page.messages.map((m) => m.id));
    // Keep later anchors within the same turn until earlier items catch up.
    // An unreadable turn shouldn't pin every subsequent answer.
    const gaps = new Set<string | undefined>();
    const rest = completed.filter((m) => {
      if (!ids.has(m.id)) gaps.add(m.turnId);
      return gaps.has(m.turnId);
    });
    if (rest.length !== completed.length)
      setCompleted((items) => (items === completed ? rest : items));
  }, [page, completed]);
  const read = useEffectEvent(refresh);
  useEffect(() => {
    setPartial(null);
    if (!stream) return;
    let disposed = false;
    let current: CodexMessage | undefined;
    let frame: number | undefined;
    const channel = new Channel<Update>();
    channel.onmessage = (update) => {
      if (update.type === "append") {
        if (current?.id !== update.id) return;
        current.text += update.delta;
        if (frame === undefined) {
          frame = requestAnimationFrame(() => {
            frame = undefined;
            if (current) setPartial({ stream, message: { ...current } });
          });
        }
        return;
      }
      if (update.type === "clear") {
        current = undefined;
        setPartial(null);
        return;
      }
      if (update.type === "replay") {
        // Replace the overlapping suffix in writer order, atomically. Some
        // earlier items may already have moved from our buffer to history.
        const replay = new Map(
          update.completed.map((m) => [m.id, assistant(m)]),
        );
        setCompleted((items) => [
          ...items.filter((m) => !replay.has(m.id)),
          ...replay.values(),
        ]);
        current = update.current ? assistant(update.current) : undefined;
        setPartial(current ? { stream, message: { ...current } } : null);
        read();
        return;
      }
      const message = assistant(update);
      if (update.type === "start") {
        current = { ...message };
        setPartial({ stream, message });
      } else {
        current = undefined;
        setPartial(null);
        setCompleted((previous) => {
          if (!message.text.trim() || previous.some((m) => m.id === message.id))
            return previous;
          return [...previous, message];
        });
      }
      read();
    };
    // A writer may already have finished. The regular history read still
    // works when this view has no live connection.
    void invoke("codex_thread_follow", { link, stream, channel }).catch(() => {
      if (!disposed) read();
    });
    return () => {
      disposed = true;
      channel.onmessage = () => {};
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [link, stream]);
  return useMemo(() => {
    const active = partial?.stream === stream ? partial?.message : undefined;
    return withReplies(
      page?.messages ?? [],
      active && !completed.some((m) => m.id === active.id)
        ? [...completed, active]
        : completed,
    );
  }, [page, completed, partial, stream]);
}
