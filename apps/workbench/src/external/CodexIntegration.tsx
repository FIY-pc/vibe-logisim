import { useEffect } from "react";
import { Flex, Switch } from "@radix-ui/themes";
import { useSettings } from "../app/hooks";
import type { Discovery } from "../codex/Navigation";
import {
  AssistantChoiceRow,
  type AssistantChoice,
} from "../conversation/AssistantChoiceRow";
import { Button, Text } from "../design/ui";
import { hasCodexAccess } from "../shared/settings";
import { desktop } from "../shared/transport";
import "./CodexIntegration.css";

export function useCodexAccess() {
  return useSettings((s) => hasCodexAccess(s.codexConnection));
}

// Keep publishing the view and observing changes from other installations
// even when the assistant and its settings are closed.
export function useCodexConnection() {
  const available = desktop();
  const refresh = useSettings((s) => s.refreshCodexConnection);
  useEffect(() => {
    if (!available) return;
    const sync = () => void refresh();
    sync();
    window.addEventListener("focus", sync);
    return () => window.removeEventListener("focus", sync);
  }, [available, refresh]);

  return { connected: useCodexAccess() };
}

export function CodexIntegration({
  discovery,
  choice,
}: {
  discovery: Discovery;
  choice: AssistantChoice;
}) {
  const connection = useSettings((s) => s.codexConnection);
  const connected = hasCodexAccess(connection);
  const busy = useSettings((s) => s.codexBusy);
  const error = useSettings((s) => s.codexError);
  const toggle = useSettings((s) => s.setCodexAccess);
  const refresh = useSettings((s) => s.refreshCodexConnection);
  const { status, checking, retry } = discovery;
  const ready = status === "ready";
  // A lost sign-in must never hide an existing permission to edit circuits.
  if (
    (!status || status === "missing") &&
    !connected &&
    !error &&
    choice.selected !== "codex"
  )
    return null;

  const availability = ready
    ? ""
    : status === "login"
      ? "请在 Codex 中登录"
      : status === "missing"
        ? "未找到本机 Codex"
        : status === "unavailable"
          ? "暂时无法确认登录状态"
          : "检查中…";
  return (
    <AssistantChoiceRow
      className="codex-integration"
      choice={choice}
      value="codex"
      disabled={!ready}
      name="Codex"
      summary={availability}
      actions={
        status &&
        !ready && (
          <Button
            variant="ghost"
            color="gray"
            disabled={checking}
            onClick={retry}
          >
            {checking ? "检查中…" : "重新检查"}
          </Button>
        )
      }
    >
      {(ready || connected || connection === "elsewhere" || error) && (
        <div className="codex-access">
          {connection === undefined ? (
            error ? (
              <Button variant="ghost" onClick={() => void refresh()}>
                重试
              </Button>
            ) : (
              <Text color="gray" kind="meta" role="status">
                正在检查电路访问权限…
              </Text>
            )
          ) : connection === "elsewhere" ? (
            <>
              <Text color="gray" kind="meta">
                Codex 已连接另一份 Vibe
                Logisim。改用后，原连接的引用和链接将失效。
              </Text>
              <Button disabled={busy} onClick={() => void toggle(true)}>
                改用这份安装
              </Button>
            </>
          ) : (
            (ready || connected) && (
              <Flex align="center" justify="between" gap="3">
                <Text kind="meta" color="gray">
                  允许通过 <bdi>@Vibe Logisim</bdi> 查看和编辑已打开的电路
                </Text>
                <Switch
                  aria-label="允许 Codex 查看和编辑已打开的电路"
                  aria-disabled={busy}
                  checked={connected}
                  onCheckedChange={(enabled) => {
                    if (!busy) void toggle(enabled);
                  }}
                />
              </Flex>
            )
          )}
          {connection === "outdated" && (
            <Button disabled={busy} onClick={() => void toggle(true)}>
              更新集成
            </Button>
          )}
          {error && (
            <Text kind="meta" color="red" role="alert">
              {error}
            </Text>
          )}
        </div>
      )}
    </AssistantChoiceRow>
  );
}
