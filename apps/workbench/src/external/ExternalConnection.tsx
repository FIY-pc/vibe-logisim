import { useEffect, useRef, useState } from "react";
import { Popover, SegmentedControl } from "@radix-ui/themes";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Check, Copy, Plug } from "lucide-react";
import { useEditor, useFiles, useView } from "../app/hooks";
import { Checkbox } from "../shared/Checkbox";
import { ProposalReview, type Review } from "./ProposalReview";
import { Button, Heading } from "../design/ui";
import { keepKeys } from "../shared/layer";
import { fullText, tip } from "../shared/Tooltips";
import { desktop } from "../shared/transport";
import { launchCommand, type Client, type Invitation } from "./commands";
import "./external.css";

type CopyState = "ready" | "done" | "manual";

type Status =
  | { phase: "preparing" }
  | { phase: "waiting" }
  | { phase: "pairing" }
  | { phase: "pending"; client: string }
  | {
      phase: "connected";
      client: string;
      proposals: boolean;
      preview: string | null;
    }
  | { phase: "closed"; reason?: string };

export function ExternalConnection() {
  return desktop() ? <Connection /> : null;
}

function Connection() {
  const { doc: activeDoc, circuit, instance, scope } = useView();
  const hidden = useFiles(
    (s) =>
      !!s.preview && s.readerMode === "single" && s.editorFocus === "material",
  );
  const doc = hidden ? null : activeDoc;
  const selected = useEditor((s) => s.selected);
  const folderId = useFiles((s) => s.folder?.id ?? null);
  const [status, setStatus] = useState<Status>({ phase: "closed" });
  const [invitation, setInvitation] = useState<Invitation>();
  const [menu, setMenu] = useState(false);
  const cancelled = useRef(false);
  const [client, setClient] = useState<Client>("Codex");
  const [copy, setCopy] = useState<CopyState>("ready");
  const config = client === "MCP JSON";
  const windows = /Win/.test(navigator.platform);
  const terminal = windows ? " PowerShell " : "本机终端";
  const [review, setReview] = useState<{
    id: string;
    file: string;
    path: string | null;
    documentId: string;
    client: string;
    data: Review;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const sequence = useRef(0);
  const current = useRef<string | null>(null);
  const preparing = status.phase === "preparing";
  const pairing = status.phase === "pairing";
  const pending = status.phase === "pending";
  const connected = status.phase === "connected";
  const active = status.phase !== "closed";
  const label = connected
    ? status.preview
      ? "审阅建议"
      : status.proposals
        ? "可提建议"
        : "只读连接"
    : preparing
      ? "正在核对"
      : pending
        ? "等待确认"
        : pairing
          ? "正在连接"
          : active
            ? "等待连接"
            : "外部连接";
  const view = () => ({
    id: doc?.id,
    revision: doc?.revision,
    path: doc?.path,
    folderId,
    circuit: circuit?.name,
    instance,
    selection: selected.scope === scope ? selected.ids : [],
    sequence: ++sequence.current,
  });

  const close = async (id: string) => {
    await invoke("external_disconnect", { id });
  };

  useEffect(
    () => () => {
      generation.current++;
      if (current.current) void close(current.current).catch(() => {});
    },
    [],
  );

  useEffect(() => {
    if (!invitation) return;
    const { id } = invitation;
    if (!doc || !circuit) {
      void close(id);
      return;
    }
    void invoke("external_view", { id, view: view() }).catch(() => {
      void close(id);
    });
  }, [
    invitation,
    doc?.id,
    doc?.path,
    doc?.revision,
    scope,
    folderId,
    instance,
    selected,
    circuit?.name,
  ]);

  async function perform(action: () => Promise<void>) {
    const token = generation.current;
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      if (generation.current === token) setError(String(reason));
    } finally {
      if (generation.current === token) setBusy(false);
    }
  }

  function cancelPreparation() {
    generation.current++;
    setStatus({ phase: "closed" });
  }

  async function copyCommand(ticket: Invitation) {
    setCopy("ready");
    const token = generation.current;
    const command = launchCommand(ticket, client, windows);
    try {
      await navigator.clipboard.writeText(command);
      if (generation.current === token) setCopy("done");
    } catch {
      if (generation.current === token) setCopy("manual");
    }
  }

  async function open() {
    const token = ++generation.current;
    setError("");
    cancelled.current = false;
    setStatus({ phase: "preparing" });
    const channel = new Channel<Status>();
    channel.onmessage = (next) => {
      if (generation.current !== token) return;
      // Only show exceptional closure reasons (expiry, a changed document,
      // a dropped client). A deliberate disconnect returns to a fresh start.
      setStatus(
        next.phase === "closed" && cancelled.current
          ? { phase: "closed" }
          : next,
      );
      if (next.phase === "closed") {
        generation.current++;
        current.current = null;
        setInvitation(undefined);
        setBusy(false);
        setError("");
      }
    };
    try {
      const result = await invoke<Invitation>("external_open", {
        view: view(),
        channel,
      });
      if (generation.current !== token) {
        await close(result.id);
        return;
      }
      current.current = result.id;
      setInvitation(result);
      setStatus({ phase: "waiting" });
      await copyCommand(result);
    } catch (reason) {
      if (generation.current !== token) return;
      setError(String(reason));
      setStatus({ phase: "closed" });
    }
  }

  async function disconnect(id: string) {
    cancelled.current = true;
    try {
      await close(id);
    } catch (reason) {
      if (current.current === id) {
        cancelled.current = false;
        setError(String(reason));
      }
    }
  }

  async function loadReview() {
    if (!invitation || !doc || status.phase !== "connected" || !status.preview)
      return;
    const token = generation.current;
    const data = await invoke<Review>("external_review", {
      id: invitation.id,
      token: status.preview,
    });
    if (generation.current !== token || current.current !== invitation.id)
      return;
    setReview({
      id: invitation.id,
      file: doc.name,
      path: doc.path ?? null,
      documentId: doc.id,
      client: status.client,
      data,
    });
    setMenu(false);
  }

  return (
    <>
      <Popover.Root
        open={menu}
        onOpenChange={(shown) => {
          setMenu(shown);
          // Do not overwrite the clipboard when a slow check finishes
          // after the user left the panel.
          if (!shown && preparing) cancelPreparation();
          if (!shown) setCopy("ready");
          if (!shown && status.phase === "closed") {
            setStatus({ phase: "closed" });
            setError("");
          }
        }}
      >
        <Popover.Trigger>
          <Button
            variant={active ? "soft" : "ghost"}
            color={active ? undefined : "gray"}
            className="external-trigger"
            data-phase={status.phase}
            data-review={connected && !!status.preview}
            {...tip(
              connected
                ? "查看或关闭外部连接"
                : "连接本机的 Codex、Claude Code 或其他 MCP 客户端",
            )}
            aria-label={active ? `外部连接，${label}` : label}
          >
            <Plug size={16} aria-hidden="true" />
            <span>{label}</span>
          </Button>
        </Popover.Trigger>
        <Popover.Content
          className="external-panel"
          width="386px"
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-label="外部连接"
          onKeyDown={keepKeys}
        >
          {!doc || !circuit ? (
            <>
              <Heading as="h2">连接外部助手</Heading>
              <p>先打开或新建一个电路，再连接 Codex 或 Claude Code。</p>
            </>
          ) : status.phase === "closed" ? (
            <>
              <Heading as="h2">连接外部助手</Heading>
              <SegmentedControl.Root
                aria-label="选择客户端"
                value={client}
                onValueChange={(value) => setClient(value as Client)}
              >
                {(["Codex", "Claude Code", "MCP JSON"] as const).map((name) => (
                  <SegmentedControl.Item
                    key={name}
                    value={name}
                    aria-label={name}
                  >
                    {name}
                  </SegmentedControl.Item>
                ))}
              </SegmentedControl.Root>
              <p>
                {config
                  ? "将配置用于本机的临时 MCP 会话，勿写入长期配置。"
                  : `在${terminal}运行命令，新开 ${client} 会话。`}
                确认访问后，助手就能读取当前电路。
              </p>
              {status.reason && <p role="status">{status.reason}</p>}
              <div className="external-actions">
                <Help>
                  <p>
                    {config
                      ? "需要支持 stdio 的 MCP 客户端。"
                      : `先安装 ${client} 命令行工具。建议在空目录运行。`}
                    无需登录内置 AI。
                  </p>
                  <p>
                    仅供本次连接使用，请勿转发。助手自身的文件权限由客户端控制。
                  </p>
                </Help>
                <Button disabled={busy} onClick={() => void open()}>
                  <Copy aria-hidden />
                  {config ? "复制临时配置" : "复制启动命令"}
                </Button>
              </div>
            </>
          ) : preparing ? (
            <>
              <Heading as="h2">正在核对文件和组件库</Heading>
              <Button
                variant="outline"
                color="gray"
                onClick={cancelPreparation}
              >
                取消连接
              </Button>
            </>
          ) : invitation && status.phase === "waiting" ? (
            <Launch
              command={launchCommand(invitation, client, windows)}
              config={config}
              terminal={terminal}
              copy={copy}
              onCopy={() => void copyCommand(invitation)}
              onCancel={() => void disconnect(invitation.id)}
            />
          ) : pairing ? (
            <>
              <Heading as="h2">正在连接</Heading>
              <p role="status">
                本次命令已使用，正在等待客户端请求访问。若要重试，请取消后重新连接。
              </p>
            </>
          ) : (
            <>
              <Heading as="h2">
                {connected ? (
                  <span role="status">
                    已连接 <bdi>{status.client}</bdi>
                  </span>
                ) : (
                  "允许读取这份电路文件？"
                )}
              </Heading>
              <div
                className="external-file"
                {...fullText(doc.path || doc.name)}
              >
                <strong dir="rtl">
                  <bdi dir="ltr">{doc.path || doc.name}</bdi>
                </strong>
                {(!doc.path || doc.dirty) && <span>未保存</span>}
              </div>
              {pending && (
                <>
                  <p role="status">
                    <strong>
                      <bdi>{status.client}</bdi>
                    </strong>{" "}
                    请求访问。名称由客户端提供，只批准你刚发起的连接。
                  </p>
                  <p>
                    助手可读取文件内全部电路、未保存的改动、选区和仿真信号，内容可能发给外部模型。
                  </p>
                </>
              )}
              {connected && (
                <>
                  {invitation && (
                    <label className="external-permission">
                      <Checkbox
                        checked={!!status.proposals}
                        disabled={busy}
                        onCheckedChange={(enabled) =>
                          void perform(() =>
                            invoke("external_allow_proposals", {
                              id: invitation.id,
                              enabled,
                            }),
                          )
                        }
                      />
                      允许提交修改建议
                    </label>
                  )}
                  <p>
                    {status.preview
                      ? "有一份建议待审阅。取消勾选将撤回这份建议。"
                      : "每次修改都需要你确认后才会应用。"}
                  </p>
                </>
              )}
            </>
          )}
          {invitation && (pairing || pending || connected) && (
            <div className="external-actions">
              {!pairing && (
                <Help>
                  <p>
                    切换文件、另存为或关闭窗口会断开连接。助手自身的文件权限由客户端控制，已发内容无法收回。
                  </p>
                  {connected && (
                    <p>
                      当前连接可读取此文件全部电路、未保存的改动、选区和仿真信号，内容可能发给外部模型。
                    </p>
                  )}
                </Help>
              )}
              <Button
                color="gray"
                variant="outline"
                onClick={() => void disconnect(invitation.id)}
              >
                {connected ? "断开连接" : pending ? "拒绝并关闭" : "取消连接"}
              </Button>
              {pending && (
                <Button
                  disabled={busy || !doc || !circuit}
                  onClick={() =>
                    void perform(() =>
                      invoke("external_approve", {
                        id: invitation.id,
                        view: view(),
                      }),
                    )
                  }
                >
                  允许只读访问
                </Button>
              )}
              {connected && status.preview && (
                <Button
                  disabled={busy}
                  onClick={() => void perform(loadReview)}
                >
                  查看改动
                </Button>
              )}
            </div>
          )}
          {error && <p role="alert">{error}</p>}
        </Popover.Content>
      </Popover.Root>
      {review && (
        <ProposalReview
          id={review.id}
          client={review.client}
          file={review.file}
          path={review.path}
          documentId={review.documentId}
          review={review.data}
          current={
            connected &&
            invitation?.id === review.id &&
            status.preview === review.data.id &&
            doc?.id === review.documentId &&
            circuit?.name === review.data.circuit
          }
          view={view}
          onClose={() => setReview(undefined)}
        />
      )}
    </>
  );
}

function Help({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <Button
        className="external-help"
        variant="ghost"
        color="gray"
        aria-expanded={shown}
        onClick={() => setShown(!shown)}
      >
        {shown ? "收起说明" : "连接说明"}
      </Button>
      {shown && <div className="external-help-body">{children}</div>}
    </>
  );
}

function Launch({
  config,
  command,
  terminal,
  copy,
  onCopy,
  onCancel,
}: {
  config: boolean;
  command: string;
  terminal: string;
  copy: CopyState;
  onCopy: () => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [shown, setShown] = useState(false);
  const label = config ? "配置" : "命令";
  useEffect(() => {
    if (copy !== "ready") setShown(copy === "manual");
  }, [copy]);
  useEffect(() => {
    if (shown) {
      field.current?.focus();
      field.current?.select();
    }
  }, [shown]);
  return (
    <>
      <Heading as="h2" aria-live="polite">
        {copy === "done" && <Check size={16} aria-hidden />}
        {copy === "done"
          ? label + "已复制"
          : copy === "manual"
            ? "请手动复制" + label
            : "等待连接"}
      </Heading>
      <p>
        {config ? "粘贴到临时 MCP 会话。" : `在${terminal}粘贴运行。`}5
        分钟内回来确认访问。
      </p>
      {shown && (
        <textarea
          ref={field}
          aria-label={config ? "MCP 配置" : "启动命令"}
          value={command}
          readOnly
          spellCheck={false}
          rows={3}
          onFocus={(e) => e.currentTarget.select()}
        />
      )}
      <div className="external-actions">
        <Button
          className="external-help"
          color="gray"
          variant="ghost"
          aria-expanded={shown}
          onClick={() => setShown(!shown)}
        >
          {shown ? "隐藏" : "查看"}
          {label}
        </Button>
        <Button color="gray" variant="outline" onClick={onCancel}>
          取消连接
        </Button>
        <Button variant="soft" onClick={onCopy}>
          {copy === "done" ? "再次复制" : "复制" + label}
        </Button>
      </div>
    </>
  );
}
