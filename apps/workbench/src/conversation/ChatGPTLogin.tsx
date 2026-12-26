import { Button, Text } from "../design/ui";
import { useEffect, useRef, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { desktop } from "../shared/transport";

const USAGE = "https://chatgpt.com/settings/usage";
export async function openChatGPTLink(url: string) {
  const parsed = new URL(url);
  if (!(
    (parsed.origin === "https://auth.openai.com" &&
      parsed.pathname === "/api/accounts/authorize") ||
    url === USAGE
  ))
    throw new Error("ChatGPT 链接无效");
  if (desktop()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
interface Login {
  attemptId: string;
  url: string;
}

// Login outlives the Add menu, but is cancelled when settings close.
export function useChatGPTLogin(
  request: <T>(method: string, args?: unknown) => Promise<T>,
  onSaved: () => Promise<unknown>,
) {
  const [login, setLogin] = useState<Login | null>(null);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (pending.current)
        void request("cancelChatGPTLogin", {
          attemptId: pending.current,
        }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!login) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await request<{
          status: string;
          error?: string;
        }>("chatGPTLoginStatus", { attemptId: login.attemptId });
        if (cancelled) return;
        if (result.status === "pending") {
          timer = setTimeout(() => void poll(), 800);
          return;
        }
        pending.current = null;
        setLogin(null);
        if (result.status === "complete") {
          await onSaved();
        } else setMessage(result.error || "已取消登录");
      } catch (e) {
        if (cancelled) return;
        setMessage(e instanceof Error ? e.message : String(e));
        timer = setTimeout(() => void poll(), 2000);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [login]);
  const begin = async (id?: string, consent = false) => {
    setWorking(true);
    setMessage("");
    try {
      const result = await request<Login>("loginChatGPT", { id, consent });
      if (!mounted.current) {
        await request("cancelChatGPTLogin", { attemptId: result.attemptId });
        return;
      }
      pending.current = result.attemptId;
      setLogin(result);
      await openChatGPTLink(result.url);
    } catch (e) {
      if (mounted.current)
        setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      if (mounted.current) setWorking(false);
    }
  };
  const cancel = async () => {
    if (!login) return;
    await request("cancelChatGPTLogin", { attemptId: login.attemptId });
    pending.current = null;
    setLogin(null);
    setMessage("已取消登录");
  };
  const logout = async (id: string) => {
    setWorking(true);
    setMessage("");
    try {
      const result = await request<{ warning?: string }>("logoutChatGPT", {
        id,
      });
      setMessage(result.warning || "");
      await onSaved();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };
  const usage = () =>
    void openChatGPTLink(USAGE).catch((e) => setMessage(String(e)));
  const notice = (login || message) && (
    <Flex direction="column" gap="2" role="status" aria-label="ChatGPT 登录">
      {login && (
        <>
          <Text as="p" mb="3">
            请在浏览器中完成登录与授权。
          </Text>
          <Flex gap="3" wrap="wrap">
            <Button
              variant="soft"
              onClick={() =>
                void openChatGPTLink(login.url).catch((e) =>
                  setMessage(String(e)),
                )
              }
            >
              打开登录页面
            </Button>
            <Button
              variant="soft"
              color="gray"
              onClick={() => void cancel().catch((e) => setMessage(String(e)))}
            >
              取消登录
            </Button>
          </Flex>
        </>
      )}
      {message && <Text as="p">{message}</Text>}
    </Flex>
  );
  return { begin, logout, usage, notice, busy: working || Boolean(login) };
}
