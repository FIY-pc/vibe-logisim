import type { Transport } from "./events.ts";

/** Local development host, either behind the browser's Vite proxy (empty
 * origin) or on an explicit address. Desktop builds inject IPC instead. */
export function httpTransport(origin: string): Transport {
  const api = origin.replace(/\/$/, "") + "/api";
  return {
    async request(request) {
      const response = await fetch(api + "/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const data = (await response.json()) as {
        error?: unknown;
        result?: unknown;
      };
      if (!response.ok || data.error) throw data.error ?? response.statusText;
      return data.result;
    },
    subscribe(listener) {
      let retry: ReturnType<typeof setTimeout> | undefined;
      let delay = 1000;
      const abort = new AbortController();
      // A reconnect starts with the host's resync and current whole run.
      async function connect() {
        try {
          const response = await fetch(api + "/events", {
            signal: abort.signal,
          });
          if (!response.ok || !response.body) {
            await response.body?.cancel();
            throw new Error("Host event stream unavailable");
          }
          delay = 1000;
          const reader = response.body.getReader();
          try {
            const decoder = new TextDecoder();
            let pending = "";
            while (!abort.signal.aborted) {
              const { done, value } = await reader.read();
              if (done) break;
              pending += decoder.decode(value, { stream: true });
              let split;
              while (
                !abort.signal.aborted &&
                (split = /\r?\n\r?\n/.exec(pending))
              ) {
                const block = pending.slice(0, split.index);
                pending = pending.slice(split.index + split[0].length);
                const data = block
                  .split(/\r?\n/)
                  .filter((l) => l.startsWith("data:"))
                  .map((l) => l.slice(5))
                  .join("\n");
                if (data) listener(JSON.parse(data));
              }
            }
          } finally {
            await reader.cancel();
          }
        } catch {
          // HTTP 5xx and interrupted streams both need a fresh subscription.
        }
        if (abort.signal.aborted) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, 15000);
        listener({ topic: "connection", data: "连接中断，正在重新连接…" });
      }
      void connect();
      return () => {
        clearTimeout(retry);
        abort.abort();
      };
    },
  };
}
