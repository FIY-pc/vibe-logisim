import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { CodexChoice } from "../conversation/store";
import { Channel, invoke } from "@tauri-apps/api/core";

export type CodexMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  images?: string[];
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
  const [error, setError] = useState("");
  const [loadingOlder, setLoadingOlder] = useState(false);
  const request = useRef<(cursor?: string) => void>(() => {});
  useEffect(() => {
    if (!visible) return;
    let disposed = false;
    let pending = false;
    let refreshAfter = false;
    let timer: ReturnType<typeof setTimeout>;
    async function read(cursor?: string) {
      if (disposed || document.visibilityState === "hidden") return;
      if (pending) {
        if (!cursor) refreshAfter = true;
        return;
      }
      clearTimeout(timer);
      pending = true;
      if (cursor) setLoadingOlder(true);
      let success = false;
      try {
        const result = await invoke<Transcript>("codex_thread_read", {
          link,
          cursor,
        });
        if (disposed) return;
        setPage((previous) => merge(previous, result, !!cursor));
        setError("");
        success = true;
      } catch (err) {
        if (!disposed) setError(String(err));
      } finally {
        pending = false;
        if (!disposed) {
          setLoadingOlder(false);
          if (refreshAfter) {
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

type Update =
  | { type: "start" | "complete"; id: string; text: string }
  | { type: "append"; id: string; delta: string }
  | { type: "clear" };

// This tail is only for display. In particular, receiving a token must not
// reload the queue, replace older pages or be treated as a durable reply.
export function useReply(
  link: string,
  stream: string | undefined,
  page: Transcript | null,
  refresh: () => void,
) {
  const [preview, setPreview] = useState<{
    stream: string;
    message: CodexMessage;
  } | null>(null);
  const read = useEffectEvent(refresh);
  useEffect(() => {
    setPreview(null);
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
            if (current) setPreview({ stream, message: { ...current } });
          });
        }
        return;
      }
      if (update.type === "clear") {
        // Discard an unfinished paragraph on stop or failure. A completed
        // paragraph stays visible until the transcript catches up.
        if (current) setPreview(null);
        current = undefined;
        return;
      }
      const message: CodexMessage = {
        id: update.id,
        role: "assistant",
        text: update.text,
      };
      current = update.type === "start" ? { ...message } : undefined;
      setPreview({ stream, message });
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
  const tail = preview?.stream === stream ? preview?.message : undefined;
  if (!tail?.text || page?.messages.some((message) => message.id === tail.id))
    return;
  return tail;
}
