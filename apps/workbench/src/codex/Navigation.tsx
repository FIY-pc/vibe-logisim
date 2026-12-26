import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../design/ui";
import { desktop } from "../shared/transport";
import "./Navigation.css";

type Availability = "ready" | "missing" | "login" | "unavailable";

// Discovery reads local sign-in state. Never enumerate conversations here.
// Share a pending check across focus events and reject replies after closing.
export function useCodexDiscovery(visible: boolean) {
  const [status, setStatus] = useState<Availability>();
  const [checking, setChecking] = useState<"manual" | "silent">();
  const current = useRef<Promise<Availability> | null>(null);
  const check = useCallback((manual: boolean) => {
    if (current.current) {
      if (manual) setChecking("manual");
      return;
    }
    setChecking(manual ? "manual" : "silent");
    const request = invoke<Availability>("codex_availability");
    current.current = request;
    const finish = (value: Availability) => {
      if (request !== current.current) return;
      current.current = null;
      setStatus(value);
      setChecking(undefined);
    };
    void request.then(finish, () => finish("unavailable"));
  }, []);
  useEffect(() => {
    if (!visible || !desktop()) return;
    const refresh = () => check(false);
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      current.current = null;
      setStatus(undefined);
      setChecking(undefined);
    };
  }, [visible, check]);
  return {
    status,
    pending: !!checking,
    checking: checking === "manual",
    retry: () => check(true),
  };
}

export type Discovery = ReturnType<typeof useCodexDiscovery>;

export function CodexStatus({ discovery }: { discovery: Discovery }) {
  const { status, checking, retry } = discovery;
  if (!status || status === "ready") return null;
  return (
    <div className="codex-discovery" role="status">
      <span>
        {status === "login"
          ? "请在 Codex 中登录。"
          : status === "missing"
            ? "未找到本机 Codex。"
            : "暂时无法确认 Codex 的登录状态。"}
      </span>
      <Button variant="ghost" color="gray" disabled={checking} onClick={retry}>
        {checking ? "检查中…" : "重新检查"}
      </Button>
    </div>
  );
}

type Listing = {
  threads: { link: string; title: string; updatedAt: number }[];
  nextCursor?: string | null;
};

// An undefined query means the history is closed, archived, or unavailable.
// Read only the title index. Neither the menu nor the query needs a transcript.
export function useThreadList(query?: string) {
  const [page, setPage] = useState<
    Listing & { query: string; busy: boolean; error?: string }
  >();
  const generation = useRef(0);

  const read = useCallback(async (query: string, previous?: Listing) => {
    const token = ++generation.current;
    const cursor = previous?.nextCursor;
    const threads = previous?.threads ?? [];
    setPage({ query, threads, nextCursor: cursor, busy: true });
    try {
      const next = await invoke<Listing>("codex_thread_list", {
        query,
        cursor,
      });
      if (token !== generation.current) return;
      const merged = new Map(threads.map((item) => [item.link, item]));
      for (const item of next.threads) merged.set(item.link, item);
      setPage({
        query,
        threads: Array.from(merged.values()),
        nextCursor: next.nextCursor,
        busy: false,
      });
    } catch (err) {
      if (token === generation.current)
        setPage({
          query,
          threads,
          nextCursor: cursor,
          busy: false,
          error: String(err),
        });
    }
  }, []);

  useEffect(() => {
    setPage(undefined);
    if (query === undefined) return;
    const timer = query ? setTimeout(() => void read(query), 200) : undefined;
    if (!query) void read(query);
    return () => {
      ++generation.current;
      clearTimeout(timer);
    };
  }, [query, read]);

  const result = page?.query === query ? page : undefined;
  return {
    threads: result?.threads ?? [],
    busy: query !== undefined && (!result || result.busy),
    error: result?.error,
    more:
      result && (result.nextCursor || result.error)
        ? () => void read(result.query, result)
        : undefined,
  };
}

// Only the explicit library view passes a free-form query to Codex.
// In the project view typing filters the same snapshot as drafts and local chats.
export function useWorkspaceThreads(scope?: string) {
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<
    Listing & { scope: string; error?: string }
  >();
  useEffect(() => {
    setPage(undefined);
    if (scope === undefined) return;
    let current = true;
    void invoke<Listing>("codex_workspace_threads", { scope }).then(
      (result) => {
        if (current) setPage({ ...result, scope });
      },
      (error) => {
        if (current) setPage({ scope, threads: [], error: String(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [scope, attempt]);
  const result = page?.scope === scope ? page : undefined;
  return {
    threads: result?.threads ?? [],
    busy: scope !== undefined && !result,
    error: result?.error,
    more: result?.error ? () => setAttempt((n) => n + 1) : undefined,
  };
}
