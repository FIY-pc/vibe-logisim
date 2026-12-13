import { useEffect, useRef, useState } from "react";
import { Popover } from "@radix-ui/themes";
import { Channel, invoke } from "@tauri-apps/api/core";
import { Check, Copy, Plug, Unplug } from "lucide-react";
import { useEditor, useFiles, useView } from "../app/hooks";
import { Checkbox } from "../shared/Checkbox";
import { ProposalReview, type Review } from "./ProposalReview";
import { Button, Heading } from "../design/ui";
import { keepKeys } from "../shared/layer";
import { fullText, tip } from "../shared/Tooltips";
import { desktop } from "../shared/transport";
import { launchCommand, type Client, type Invitation } from "./commands";
import "./external.css";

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

  async function open() {
    const token = ++generation.current;
    setError("");
    setStatus({ phase: "preparing" });
    const channel = new Channel<Status>();
    channel.onmessage = (next) => {
      if (generation.current !== token) return;
      setStatus(next);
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
    } catch (reason) {
      if (generation.current !== token) return;
      setError(String(reason));
      setStatus({ phase: "closed" });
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
      <Popover.Root open={menu} onOpenChange={setMenu}>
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
          <Heading as="h2">{connected ? "正在共享" : "连接外部助手"}</Heading>
          {doc && (
            <div className="external-file" {...fullText(doc.path || doc.name)}>
              <strong dir="rtl">
                <bdi dir="ltr">{doc.path || doc.name}</bdi>
              </strong>
              {(!doc.path || doc.dirty) && <span>未保存</span>}
            </div>
          )}
          {!doc || !circuit ? (
            <p>请先打开一个电路文件。</p>
          ) : (
            <>
              <p>
                本连接可读此文件全部电路、未保存改动、选区和仿真信号。内容可能发给外部模型。
              </p>
              {status.phase === "closed" && (
                <>
                  {status.reason && <p role="status">{status.reason}</p>}
                  <Button disabled={busy} onClick={() => void open()}>
                    生成本次连接命令
                  </Button>
                </>
              )}
              {invitation && status.phase === "waiting" && (
                <Launch invitation={invitation} />
              )}
              {pairing && (
                <p role="status">
                  本次命令已使用，正在等待客户端发出请求。若要换客户端，请取消后重新生成命令。
                </p>
              )}
              {pending && (
                <p role="status">
                  本机客户端 <bdi>{status.client}</bdi>{" "}
                  请求只读访问。名称由客户端提供，请只批准自己刚发起的连接。
                </p>
              )}
              {connected && (
                <>
                  <p role="status">
                    <bdi>{status.client}</bdi> ·{" "}
                    {status.proposals ? "可提交建议" : "只读"}
                  </p>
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
                      ? "有一份建议等待你审阅。关闭建议权限将取消这份建议。"
                      : "通过本连接提交的建议，需你逐次确认才会应用。"}
                  </p>
                  {status.preview && (
                    <Button
                      disabled={busy}
                      onClick={() => void perform(loadReview)}
                    >
                      查看改动
                    </Button>
                  )}
                  <p>切换文件、另存为或关闭窗口会断开连接。</p>
                </>
              )}
            </>
          )}
          {preparing && (
            <>
              <p role="status">正在核对源文件和组件库，你可以继续编辑。</p>
              <Button
                variant="outline"
                color="gray"
                onClick={cancelPreparation}
              >
                取消连接
              </Button>
            </>
          )}
          {invitation && (
            <div className="external-actions">
              <Button
                color="gray"
                variant="outline"
                onClick={() =>
                  void close(invitation.id).catch((reason) => {
                    if (current.current === invitation.id)
                      setError(String(reason));
                  })
                }
              >
                {connected && <Unplug size={15} aria-hidden="true" />}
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
            </div>
          )}
          {error && <p role="alert">{error}</p>}
          {doc && circuit && !preparing && (
            <p className="external-boundary">
              {status.phase === "closed" && status.reason
                ? "旧命令已失效。客户端可能仍显示已连接，已发内容无法收回。"
                : "外部连接无需启动内置 AI。助手的文件权限由客户端控制，断开无法收回已发内容。"}
            </p>
          )}
        </Popover.Content>
      </Popover.Root>
      {review && (
        <ProposalReview
          id={review.id}
          client={review.client}
          file={review.file}
          path={review.path}
          nested={instance.length > 0}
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

function Launch({ invitation }: { invitation: Invitation }) {
  const [client, setClient] = useState<Client>("Codex");
  const [copy, setCopy] = useState<"ready" | "done" | "manual">("ready");
  const field = useRef<HTMLTextAreaElement>(null);
  const windows = /Win/.test(navigator.platform);
  const command = launchCommand(invitation, client, windows);
  const config = client === "MCP JSON";
  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      field.current?.focus();
      field.current?.select();
      if (!document.execCommand("copy")) {
        setCopy("manual");
        return;
      }
    }
    setCopy("done");
  }
  return (
    <>
      <div className="external-clients" role="group" aria-label="选择客户端">
        {(["Codex", "Claude Code", "MCP JSON"] as const).map((name) => (
          <Button
            key={name}
            aria-pressed={name === client}
            variant={name === client ? "soft" : "ghost"}
            color={name === client ? undefined : "gray"}
            onClick={() => {
              setClient(name);
              setCopy("ready");
            }}
          >
            {name}
          </Button>
        ))}
      </div>
      <p>
        {config
          ? "仅供支持 stdio 的 MCP 临时会话使用，请勿保存到长期配置。"
          : `需已安装 ${client} 命令行工具。建议在空目录用${windows ? " PowerShell " : "终端"}启动新会话。`}
        请在 5 分钟内回到这里确认。
      </p>
      <textarea
        ref={field}
        aria-label={config ? "MCP 配置" : "启动命令"}
        value={command}
        readOnly
        spellCheck={false}
        rows={3}
        onFocus={(e) => e.currentTarget.select()}
      />
      <Button variant="soft" onClick={() => void copyCommand()}>
        {copy === "done" ? <Check size={15} /> : <Copy size={15} />}
        {copy === "done"
          ? "已复制"
          : copy === "manual"
            ? "请手动复制选中文字"
            : config
              ? "复制配置"
              : "复制命令"}
      </Button>
    </>
  );
}
