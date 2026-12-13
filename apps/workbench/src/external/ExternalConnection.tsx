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
  | { phase: "waiting" }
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
  const pending = status.phase === "pending";
  const connected = status.phase === "connected";
  const active = status.phase !== "closed";
  const label = connected
    ? status.preview
      ? "审阅建议"
      : status.proposals
        ? "可提建议"
        : "只读连接"
    : pending
      ? "等待确认"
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
    setError("");
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  async function open() {
    const token = ++generation.current;
    const channel = new Channel<Status>();
    channel.onmessage = (next) => {
      if (generation.current !== token) return;
      setStatus(next);
      if (next.phase === "closed") {
        generation.current++;
        current.current = null;
        setInvitation(undefined);
      }
    };
    const result = await invoke<Invitation>("external_open", {
      view: view(),
      channel,
    });
    if (generation.current !== token) return close(result.id);
    current.current = result.id;
    setInvitation(result);
    setStatus({ phase: "waiting" });
  }

  async function loadReview() {
    if (!invitation || !doc || status.phase !== "connected" || !status.preview)
      return;
    const data = await invoke<Review>("external_review", {
      id: invitation.id,
      token: status.preview,
    });
    if (current.current !== invitation.id) return;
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
                仅共享本文件的各页电路，包括未保存的修改、当前选区和仿真信号。内容可能发送给外部模型。
              </p>
              {status.phase === "closed" && (
                <>
                  {status.reason && <p role="status">{status.reason}</p>}
                  <Button disabled={busy} onClick={() => void perform(open)}>
                    生成本次连接命令
                  </Button>
                </>
              )}
              {invitation && status.phase === "waiting" && (
                <Launch invitation={invitation} />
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
                      : "每份建议都需你确认才会应用。"}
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
          {invitation && (
            <div className="external-actions">
              <Button
                color="gray"
                variant="outline"
                onClick={() =>
                  void close(invitation.id).catch((reason) =>
                    setError(String(reason)),
                  )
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
          ? "将配置提供给本次 MCP 会话"
          : `在${windows ? " PowerShell " : "终端"}运行命令`}
        ，5 分钟内回到这里确认。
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
