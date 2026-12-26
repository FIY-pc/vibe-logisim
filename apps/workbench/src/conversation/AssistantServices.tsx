import {
  ChartNoAxesColumn,
  KeyRound,
  LogOut,
  Pencil,
  Plus,
  Trash2,
  UserPlus,
} from "lucide-react";
import { publicText } from "../../../../packages/agent-runtime/src/models/public-fields.mts";
import type { Discovery } from "../codex/Navigation";
import { ActionRow, Button, Text } from "../design/ui";
import { CodexIntegration } from "../external/CodexIntegration";
import { Menu, MenuItem, MenuSeparator } from "../shared/Menu";
import { AssistantChoiceRow, type AssistantChoice } from "./AssistantChoiceRow";
import { useChatGPTLogin } from "./ChatGPTLogin";
import type { ProviderConfiguration } from "./ProviderSettings";

function serviceName(service: Partial<ProviderConfiguration>) {
  if (service.auth === "chatgpt") return "ChatGPT";
  const name = publicText(service.name || service.baseUrl || "");
  if (name === "Codex" || name === "ChatGPT") return name + " API";
  return name;
}

// A subscription's stored label includes an internal identifier. Use its
// account data instead. Accounts can change order on every token refresh.
export function configurationName(
  service: Partial<ProviderConfiguration>,
  services: ProviderConfiguration[],
  context: "row" | "title" = "title",
) {
  const name = serviceName(service);
  let same = services.filter((item) => serviceName(item) === name);
  if (same.length < 2) return name;
  if (service.auth === "chatgpt") {
    const email = service.account?.email;
    same = same
      .filter((item) => item.account?.email === email)
      .sort((a, b) => (a.id ?? "").localeCompare(b.id ?? ""));
    if (same.length < 2)
      return context === "row" || !email
        ? name
        : name + " · " + publicText(email);
  }
  const index = same.findIndex((item) => item.id === service.id);
  return index < 0 ? name : name + " " + (index + 1);
}

function endpoint(baseUrl: string, full = false) {
  try {
    const url = new URL(baseUrl);
    const path = url.pathname.replace(/\/+$/, "");
    if (full) return publicText(url.origin + path);
    return publicText(url.host + (path === "/v1" ? "" : path));
  } catch {
    return publicText(baseUrl);
  }
}

export function AssistantServices({
  selection,
  discovery,
  services,
  providerId,
  canBind,
  onBind,
  onEdit,
  onRemove,
  request,
  onSaved,
}: {
  selection: AssistantChoice;
  discovery?: Discovery;
  services: ProviderConfiguration[];
  providerId?: string;
  canBind: boolean;
  onBind: (service: ProviderConfiguration) => void;
  onEdit: (service: ProviderConfiguration | null) => void;
  onRemove: (service: ProviderConfiguration) => void;
  request: <T>(method: string, args?: unknown) => Promise<T>;
  onSaved: () => Promise<unknown>;
}) {
  const login = useChatGPTLogin(request, onSaved);
  const accounts = services.filter((s) => s.auth === "chatgpt");
  const apis = services.filter((s) => s.auth !== "chatgpt");
  // Keep the scheme and route when a short address would hide a difference.
  const apiSummary = (url: string) => {
    const short = endpoint(url);
    return apis.some(
      (other) => other.baseUrl !== url && endpoint(other.baseUrl) === short,
    )
      ? endpoint(url, true)
      : short;
  };
  const locked = selection.busy;
  const accountBusy = locked || login.busy;
  const first = !services.length && discovery?.status !== "ready";
  const addAccount = () => void login.begin();
  const addApi = () => onEdit(null);
  function renderService(service: ProviderConfiguration) {
    const { id, account } = service;
    const subscription = service.auth === "chatgpt";
    const ready = !subscription || (account?.connected && account.planEnabled);
    const classroom =
      !subscription && service.baseUrl.includes("/api/classrooms/");
    const name = configurationName(service, services, "row");
    const email = publicText(account?.email ?? "");
    const summary = subscription
      ? [
          email,
          !account?.connected
            ? "已退出登录"
            : !ready
              ? "尚未授权使用订阅额度"
              : "",
        ]
          .filter(Boolean)
          .join(" · ") || "ChatGPT 订阅"
      : classroom
        ? "课堂提供 · 配置由教师管理"
        : apiSummary(service.baseUrl);
    const busy = subscription ? accountBusy : locked;
    const commands = subscription ? (
      <>
        <MenuItem icon={<ChartNoAxesColumn size={16} />} onSelect={login.usage}>
          管理用量
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<LogOut size={16} />}
          disabled={!id}
          danger
          onSelect={() => id && void login.logout(id)}
        >
          退出登录
        </MenuItem>
      </>
    ) : classroom ? (
      <MenuItem
        icon={<Trash2 size={16} />}
        danger
        onSelect={() => onRemove(service)}
      >
        移除服务…
      </MenuItem>
    ) : (
      <MenuItem icon={<Pencil size={16} />} onSelect={() => onEdit(service)}>
        编辑配置
      </MenuItem>
    );
    return (
      <AssistantChoiceRow
        key={id || service.baseUrl}
        choice={selection}
        value={`service:${id}`}
        name={name}
        summary={summary}
        disabled={!id || !ready || (subscription && login.busy)}
        actions={
          <>
            {!ready && (
              <Button
                variant="ghost"
                data-oai-siwc-button
                disabled={busy}
                onClick={() =>
                  void login.begin(id, Boolean(account?.connected))
                }
              >
                {account?.connected ? "授权" : "登录"}
              </Button>
            )}
            {canBind && id && id !== providerId && ready && (
              <Button
                variant="soft"
                disabled={busy}
                onClick={() => onBind(service)}
              >
                用于此对话
              </Button>
            )}
            {(!subscription || account?.connected) && (
              <Menu
                label={`管理 ${name}${email ? " " + email : ""}`}
                disabled={busy}
              >
                {commands}
              </Menu>
            )}
          </>
        }
      />
    );
  }
  return (
    <>
      <div className="ai-service-group">
        {!first && (
          <div className="ai-service-heading">
            <Text color="gray" weight="medium">
              新对话使用
            </Text>
            <Menu
              label="添加配置"
              className="ai-add-service"
              disabled={locked}
              trigger={
                <>
                  <Plus size={16} aria-hidden="true" />
                  添加配置
                </>
              }
            >
              <MenuItem
                icon={<UserPlus size={16} />}
                disabled={accountBusy}
                onSelect={addAccount}
              >
                <span data-oai-siwc-button>
                  {accounts.length ? "添加 ChatGPT 账号" : "使用 ChatGPT 订阅"}
                </span>
              </MenuItem>
              <MenuItem icon={<KeyRound size={16} />} onSelect={addApi}>
                添加自定义 API
              </MenuItem>
            </Menu>
          </div>
        )}
        <ul className="ai-service-options" aria-label="新对话使用">
          {discovery && (
            <CodexIntegration discovery={discovery} choice={selection} />
          )}
          {[...apis, ...accounts].map(renderService)}
        </ul>
        {first && (
          <div className="ai-service-start">
            <ActionRow
              data-oai-siwc-button
              disabled={accountBusy}
              onClick={addAccount}
            >
              <UserPlus size={16} />
              <span>使用 ChatGPT 订阅</span>
            </ActionRow>
            <ActionRow disabled={locked} onClick={addApi}>
              <KeyRound size={16} />
              <span>添加自定义 API</span>
            </ActionRow>
          </div>
        )}
      </div>
      {login.notice}
    </>
  );
}
