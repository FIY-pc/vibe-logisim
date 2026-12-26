import { Button, Heading, IconButton, Text, TextField } from "../design/ui";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ArrowLeft, Check } from "lucide-react";
import { Box, Callout, DataList, Flex, Select } from "@radix-ui/themes";
import { DialogFrame, DialogBody, DialogFooter } from "../shared/Dialog";
import type { Discovery } from "../codex/Navigation";
import { AssistantServices, configurationName } from "./AssistantServices";
import type { AssistantChoice } from "./AssistantChoiceRow";
import { publicText } from "../../../../packages/agent-runtime/src/models/public-fields.mts";
import { ProviderModelInput } from "./ProviderModelInput";
import { ProviderParameters, useModelSpecs } from "./ProviderParameters";
import { runtimeReasoning } from "./RuntimeReasoning";
import type { ParameterOverrides } from "../../../../packages/agent-runtime/src/models/parameters.mts";
export interface ProviderConfiguration extends ParameterOverrides {
  models?: string[];
  id?: string;
  auth?: "chatgpt";
  account?: { email: string; connected: boolean; planEnabled: boolean };
  name: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyHint?: string;
  api: string;
  model: string;
  effort: string;
}
interface ProbeResult {
  ok: boolean;
  message?: string;
  hint?: string;
  elapsedMs?: number;
  models?: string[] | null;
}
const empty = (): ProviderConfiguration => ({
  name: "",
  baseUrl: "",
  apiKey: "",
  api: "openai-completions",
  model: "",
  effort: "none",
});
function ProviderForm({
  provider,
  container,
  busy,
  request,
  onSaved,
  onClose,
  onWorking,
  heading,
  onRemove,
  preserveConversation,
}: {
  heading: ReactNode;
  onRemove?: () => void;
  preserveConversation?: boolean;
  provider: Partial<ProviderConfiguration> | null;
  container?: HTMLElement;
  busy: boolean;
  request: <T>(method: string, args?: unknown) => Promise<T>;
  onSaved: () => Promise<unknown>;
  onClose: () => void;
  onWorking: (working: boolean) => void;
}) {
  const [form, setForm] = useState(() => ({
    ...empty(),
    ...provider,
    apiKey: "",
  }));
  const [working, setWorking] = useState<"probe" | "save" | null>(null);
  const presets = {
    custom: { name: "自定义接口", baseUrl: "", api: "openai-completions" },
    openai: {
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      api: "openai-responses",
    },
    deepseek: {
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com/v1",
      api: "openai-completions",
    },
    anthropic: {
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com",
      api: "anthropic-messages",
    },
    openrouter: {
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      api: "openai-completions",
    },
  };
  const [preset, setPreset] = useState(
    provider
      ? Object.entries(presets).find(
          ([, value]) =>
            value.baseUrl === provider.baseUrl && value.api === provider.api,
        )?.[0] || "custom"
      : "custom",
  );
  const [source, setSource] = useState(0);
  const [catalogVersion, setCatalogVersion] = useState(0);
  const specs = useModelSpecs(request, form, catalogVersion);
  const sameEndpoint = Boolean(
    form.apiKeyHint &&
    form.api === provider?.api &&
    form.baseUrl.replace(/\/+$/, "") === provider?.baseUrl?.replace(/\/+$/, ""),
  );
  const canLoad = Boolean(
    form.baseUrl.trim() && (form.apiKey.trim() || sameEndpoint),
  );
  const drafts = useRef(
    new Map<string, ParameterOverrides & { effort: string }>(),
  );
  const identity = (config: ProviderConfiguration) =>
    JSON.stringify([
      config.baseUrl.trim().replace(/\/+$/, ""),
      config.api,
      config.model.trim(),
    ]);
  const inventory = useRef(provider?.models);
  const inventoryVersion = useRef(0);
  useEffect(() => {
    onWorking(Boolean(working));
    return () => onWorking(false);
  }, [working, onWorking]);
  const [result, setResult] = useState<{
    error: boolean;
    message: string;
  } | null>(null);
  const alert = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (result?.error) alert.current?.scrollIntoView({ block: "nearest" });
  }, [result]);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const update = (values: Partial<ProviderConfiguration>) => {
    generation.current++;
    const next = { ...form, ...values };
    if (identity(next) !== identity(form)) {
      const { contextWindow, maxOutput, vision, effort } = form;
      if (
        contextWindow != null ||
        maxOutput != null ||
        vision != null ||
        effort !== "none"
      ) {
        drafts.current.set(identity(form), {
          contextWindow,
          maxOutput,
          vision,
          effort,
        });
      } else drafts.current.delete(identity(form));
      Object.assign(
        next,
        drafts.current.get(identity(next)) ?? {
          contextWindow: undefined,
          maxOutput: undefined,
          vision: undefined,
          effort: "none",
        },
      );
    }
    if (
      next.baseUrl !== form.baseUrl ||
      next.api !== form.api ||
      next.apiKey !== form.apiKey
    ) {
      next.models = undefined;
      inventory.current = undefined;
      setSource(++inventoryVersion.current);
    }
    setForm(next);
    setResult(null);
  };
  const load = async () => {
    const { id, api, baseUrl, apiKey } = form;
    // The account list and public specifications are independent. A slow
    // metadata download must not hold up the list or replace a typed name.
    void request<boolean>("refreshModelCatalog", {
      baseUrl,
      model: form.model.trim(),
    })
      .then((changed) => {
        if (changed && source === inventoryVersion.current)
          setCatalogVersion((version) => version + 1);
      })
      .catch(() => {});
    const response = await request<ProbeResult>("discover", {
      id,
      api,
      baseUrl,
      apiKey,
    });
    if (!response.ok) throw new Error(response.message || "读取失败");
    const models = response.models || [];
    if (source === inventoryVersion.current) {
      inventory.current = models;
      // The account list may include limits and controls for a typed name.
      setCatalogVersion((version) => version + 1);
    }
    return models;
  };
  const probe = async () => {
    const token = ++generation.current;
    setWorking("probe");
    setResult(null);
    try {
      const response = await request<ProbeResult>("probe", form);
      if (token !== generation.current) return;
      if (!response.ok)
        throw new Error(
          [response.message || "连接失败", response.hint]
            .filter(Boolean)
            .join("。"),
        );
      setResult({
        error: false,
        message: `文本请求成功${response.elapsedMs ? ` · ${response.elapsedMs} ms` : ""}`,
      });
    } catch (e) {
      if (token === generation.current)
        setResult({
          error: true,
          message: e instanceof Error ? e.message : String(e),
        });
    } finally {
      if (token === generation.current) setWorking(null);
    }
  };
  const locked = busy || Boolean(working);
  const reasoning =
    specs === undefined
      ? undefined
      : runtimeReasoning(specs?.reasoningControl, form.effort);
  const canSubmit =
    !locked &&
    !!preset &&
    canLoad &&
    !!form.model.trim() &&
    (form.effort === "none" || (reasoning && !reasoning.unavailable));
  return (
    <form
      className="dialog-form ai-provider-form"
      aria-busy={Boolean(working)}
      onSubmit={(e) => {
        e.preventDefault();
        if (!canSubmit) return;
        setWorking("save");
        setResult(null);
        void request("configure", {
          ...form,
          models: inventory.current,
          preserveConversation,
        })
          .then(onSaved)
          .then(onClose)
          .catch((e) =>
            setResult({
              error: true,
              message: e instanceof Error ? e.message : String(e),
            }),
          )
          .finally(() => setWorking(null));
      }}
    >
      <DialogBody className="ai-settings-content">
        {heading}
        <Flex direction="column" gap="2">
          <Text weight="medium">服务</Text>
          <Select.Root
            value={preset}
            disabled={locked}
            onValueChange={(value) => {
              const key = value as keyof typeof presets;
              setPreset(key);
              if (key === "custom") {
                const previous = presets[preset as keyof typeof presets];
                if (form.name === previous.name) update({ name: "" });
                return;
              }
              const selected = presets[key];
              update({
                ...selected,
                apiKey: selected.baseUrl === form.baseUrl ? form.apiKey : "",
              });
            }}
          >
            <Select.Trigger aria-label="服务类型" placeholder="选择服务" />
            <Select.Content container={container}>
              {Object.entries(presets).map(([key, value]) => (
                <Select.Item key={key} value={key}>
                  {value.name}
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        </Flex>
        {preset && (
          <>
            {preset === "custom" ? (
              <div className="provider-parameter-grid">
                <Text as="label" className="ai-settings-field">
                  接口地址
                  <TextField.Root
                    required
                    disabled={locked}
                    value={form.baseUrl}
                    onChange={(e) => update({ baseUrl: e.target.value })}
                    placeholder="https://…/v1"
                  />
                </Text>
                <Flex direction="column" gap="2">
                  <Text weight="medium">协议</Text>
                  <Select.Root
                    disabled={locked}
                    value={form.api}
                    onValueChange={(api) => update({ api })}
                  >
                    <Select.Trigger aria-label="协议" />
                    <Select.Content container={container}>
                      <Select.Item value="openai-completions">
                        Chat Completions
                      </Select.Item>
                      <Select.Item value="openai-responses">
                        Responses
                      </Select.Item>
                      <Select.Item value="anthropic-messages">
                        Anthropic Messages
                      </Select.Item>
                    </Select.Content>
                  </Select.Root>
                </Flex>
              </div>
            ) : (
              <Text color="gray">{form.baseUrl}</Text>
            )}
            <Text as="label" className="ai-settings-field">
              API 密钥
              <TextField.Root
                type="password"
                disabled={locked}
                value={form.apiKey}
                onChange={(e) => update({ apiKey: e.target.value })}
                autoComplete="off"
                placeholder={sameEndpoint ? "留空保留现有密钥" : ""}
              />
            </Text>
            <Box>
              <Text as="div" weight="medium" mb="2">
                模型
              </Text>
              <ProviderModelInput
                value={form.model}
                disabled={locked}
                key={source}
                load={load}
                canLoad={canLoad}
                onChange={(model) => update({ model })}
              />
            </Box>
            {form.model.trim() && (
              <ProviderParameters
                form={form}
                update={update}
                specs={specs}
                reasoning={reasoning}
                disabled={locked}
                container={container}
              />
            )}
            <Flex gap="3" wrap="wrap" align="center">
              <Button
                type="button"
                variant="soft"
                loading={working === "probe"}
                disabled={!canSubmit}
                onClick={() => void probe()}
              >
                {working === "probe" ? "正在检测…" : "检测连接"}
              </Button>
              {result && !result.error ? (
                <Text role="status" className="provider-verified">
                  {result.message}
                </Text>
              ) : (
                <Text color="gray">发送一次文本请求，可能消耗额度</Text>
              )}
            </Flex>
            {result?.error && (
              <Callout.Root color="red" role="alert" ref={alert} size="2">
                <Callout.Text>{result.message}</Callout.Text>
              </Callout.Root>
            )}
          </>
        )}
      </DialogBody>
      <DialogFooter>
        {onRemove && (
          <Button
            type="button"
            variant="soft"
            color="red"
            disabled={locked}
            onClick={onRemove}
            style={{ marginInlineEnd: "auto" }}
          >
            移除服务…
          </Button>
        )}
        <Button
          type="button"
          variant="soft"
          color="gray"
          disabled={working === "save"}
          onClick={onClose}
        >
          取消
        </Button>
        <Button
          type="submit"
          loading={working === "save"}
          disabled={!canSubmit}
        >
          <Check size={16} />
          {working === "save" ? "正在保存…" : "保存"}
        </Button>
      </DialogFooter>
    </form>
  );
}

interface SettingsProps {
  choice?: {
    selected: string | null;
    choose: (id: string) => Promise<void>;
    currentName?: string;
    start?: () => void;
  };
  services: ProviderConfiguration[];
  provider: Partial<ProviderConfiguration> | null;
  defaultServiceId?: string | null;
  conversationId?: string | null;
  hasHistory?: boolean;
  discovery?: Discovery;
  preserveConversation?: boolean;
  configurationError?: string;
  busy: boolean;
  request: <T>(method: string, args?: unknown) => Promise<T>;
  onSaved: () => Promise<unknown>;
  onClose: () => void;
}

/** Selecting a destination for new conversations is independent of repairing
 * the current conversation and managing the individual services. */
export function ProviderSettings(props: SettingsProps) {
  const { services, provider, request, onSaved, onClose, discovery, choice } =
    props;
  const group = useId();
  const canBind = Boolean(
    props.conversationId &&
    (!choice || props.configurationError || !provider?.id),
  );
  const [opener] = useState(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const origin = useRef<HTMLSpanElement>(null);
  const [container, setContainer] = useState<HTMLElement | undefined | null>(
    null,
  );
  useLayoutEffect(() => {
    setContainer(
      origin.current?.closest<HTMLDialogElement>("dialog[open]") ?? undefined,
    );
  }, []);
  const heading = useRef<HTMLHeadingElement>(null);
  const home = useRef<HTMLSpanElement>(null);
  const [page, setPage] = useState<"services" | "edit" | "confirm">("services");
  const [editing, setEditing] = useState<Partial<ProviderConfiguration> | null>(
    null,
  );
  const [confirmation, setConfirmation] = useState<{
    kind: "bind" | "remove";
    service: Partial<ProviderConfiguration>;
    conversationId?: string | null;
  } | null>(null);
  const [working, setWorking] = useState(false);
  const [formWorking, setFormWorking] = useState(false);
  const [error, setError] = useState("");
  const alert = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: "nearest" });
  }, [error]);
  const locked = props.busy || working || formWorking;
  useEffect(() => {
    (heading.current ?? home.current)?.focus();
  }, [page]);
  const navigate = (next: typeof page) => {
    setError("");
    setPage(next);
  };
  const run = async (work: () => Promise<unknown>, next?: typeof page) => {
    if (locked) return;
    setWorking(true);
    setError("");
    try {
      await work();
      if (next) setPage(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setWorking(false);
    }
  };
  const action = (work: () => Promise<unknown>, next?: typeof page) =>
    run(async () => {
      await work();
      await onSaved();
    }, next);
  // The classroom settings can also open on their own, without a Codex
  // destination or chat draft. There only the runtime default is available.
  const selection: AssistantChoice = {
    group,
    selected: choice
      ? choice.selected
      : props.defaultServiceId
        ? `service:${props.defaultServiceId}`
        : null,
    busy: locked,
    choose: (value) => {
      if (choice) void run(() => choice.choose(value));
      else
        void action(() =>
          request("defaultProvider", { id: value.slice("service:".length) }),
        );
    },
  };
  const bind = (
    service: Partial<ProviderConfiguration>,
    conversationId = props.conversationId,
  ) =>
    request("bindProvider", {
      id: service.id,
      baseUrl: service.baseUrl,
      api: service.api,
      conversationId,
    });
  const chooseForConversation = (service: ProviderConfiguration) => {
    if (props.hasHistory) {
      setConfirmation({
        kind: "bind",
        service,
        conversationId: props.conversationId,
      });
      navigate("confirm");
    } else void action(() => bind(service));
  };
  const edit = (service: Partial<ProviderConfiguration> | null) => {
    setEditing(service);
    navigate("edit");
  };
  const title =
    page === "edit"
      ? editing
        ? "编辑模型服务"
        : "添加模型服务"
      : page === "confirm"
        ? confirmation?.kind === "remove"
          ? "移除模型服务"
          : "更换此对话的模型服务"
        : "模型服务";
  const back = () => navigate("services");
  if (container === null) return <span ref={origin} hidden />;
  const pageHeading = (
    <Flex align="center" gap="3">
      {page !== "services" && (
        <IconButton
          type="button"
          aria-label="返回模型服务"
          variant="soft"
          color="gray"
          disabled={working || formWorking}
          onClick={back}
        >
          <ArrowLeft size={16} />
        </IconButton>
      )}
      <Heading as="h3" ref={heading} tabIndex={-1}>
        {title}
      </Heading>
    </Flex>
  );
  return (
    <>
      <span ref={origin} hidden />
      <DialogFrame
        title={
          <span ref={home} tabIndex={-1}>
            助手设置
          </span>
        }
        closeLabel="关闭助手设置"
        closeDisabled={working || formWorking}
        onClose={onClose}
        container={container}
        className={
          page === "services"
            ? "ai-settings-panel ai-settings-list"
            : "ai-settings-panel"
        }
        aria-modal="true"
        maxWidth={
          page === "edit"
            ? "min(720px, calc(100vw - 2 * var(--space-4)))"
            : "min(448px, calc(100vw - 2 * var(--space-4)))"
        }
        align="center"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (heading.current ?? home.current)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener?.isConnected) opener.focus();
        }}
        onEscapeKeyDown={(event) => {
          if (working || formWorking) event.preventDefault();
          else if (page !== "services") {
            event.preventDefault();
            back();
          }
        }}
        onInteractOutside={(event) => event.preventDefault()}
      >
        {page === "edit" ? (
          <ProviderForm
            container={container}
            preserveConversation={props.preserveConversation}
            key={editing?.id || editing?.baseUrl || "new"}
            provider={editing}
            busy={props.busy}
            request={request}
            onSaved={onSaved}
            onWorking={setFormWorking}
            onClose={back}
            heading={pageHeading}
            onRemove={
              editing
                ? () => {
                    setConfirmation({ kind: "remove", service: editing });
                    navigate("confirm");
                  }
                : undefined
            }
          />
        ) : (
          <DialogBody className="ai-settings-content">
            {page !== "services" && pageHeading}
            {page === "services" && (
              <>
                {props.configurationError && (
                  <Callout.Root color="red" role="alert">
                    <Callout.Text>{props.configurationError}</Callout.Text>
                  </Callout.Root>
                )}
                <AssistantServices
                  selection={selection}
                  discovery={choice ? discovery : undefined}
                  services={services}
                  providerId={
                    props.configurationError ? undefined : provider?.id
                  }
                  canBind={canBind}
                  onBind={chooseForConversation}
                  onEdit={edit}
                  onRemove={(service) => {
                    setConfirmation({ kind: "remove", service });
                    navigate("confirm");
                  }}
                  request={request}
                  onSaved={onSaved}
                />
              </>
            )}
            {page === "confirm" && confirmation && (
              <>
                <DataList.Root size="2" className="ai-service-details">
                  {confirmation.kind === "bind" && (
                    <DataList.Item>
                      <DataList.Label>当前</DataList.Label>
                      <DataList.Value>
                        <Flex direction="column" gap="1">
                          <Text weight="medium">
                            {provider
                              ? configurationName(provider, services) ||
                                publicText(provider.model || "未绑定")
                              : "未绑定"}
                          </Text>
                          <Text color="gray">
                            {publicText(provider?.baseUrl || "")}
                          </Text>
                        </Flex>
                      </DataList.Value>
                    </DataList.Item>
                  )}
                  <DataList.Item>
                    <DataList.Label>
                      {confirmation.kind === "bind" ? "更换为" : "移除"}
                    </DataList.Label>
                    <DataList.Value>
                      <Flex direction="column" gap="1">
                        <Text weight="medium">
                          {configurationName(confirmation.service, services)}
                        </Text>
                        <Text color="gray">
                          {publicText(confirmation.service.baseUrl || "")}
                        </Text>
                      </Flex>
                    </DataList.Value>
                  </DataList.Item>
                </DataList.Root>
                <Text as="p">
                  {confirmation.kind === "bind"
                    ? "已有历史将随下一次提问发送给这个服务。"
                    : "使用它的对话仍会保留，继续提问前需要重新选择服务。"}
                </Text>
                <Flex gap="3" justify="end" wrap="wrap">
                  <Button
                    variant="soft"
                    color="gray"
                    disabled={working || formWorking}
                    onClick={back}
                  >
                    取消
                  </Button>
                  <Button
                    color={confirmation.kind === "remove" ? "red" : undefined}
                    loading={working}
                    disabled={locked}
                    onClick={() =>
                      void action(
                        () =>
                          confirmation.kind === "bind"
                            ? bind(
                                confirmation.service,
                                confirmation.conversationId,
                              )
                            : request("removeProvider", {
                                id: confirmation.service.id,
                              }),
                        "services",
                      )
                    }
                  >
                    {confirmation.kind === "bind" ? "更换服务" : "移除服务"}
                  </Button>
                </Flex>
              </>
            )}
            {error && (
              <Callout.Root color="red" role="alert" ref={alert}>
                <Callout.Text>{error}</Callout.Text>
              </Callout.Root>
            )}
          </DialogBody>
        )}
        {page === "services" && choice?.currentName && (
          <Flex
            className="ai-choice-current"
            align="center"
            justify="between"
            gap="2"
          >
            <Text role="status" color="gray">
              当前对话仍使用 {publicText(choice.currentName)}
            </Text>
            {choice.start && (
              <Button variant="soft" disabled={locked} onClick={choice.start}>
                新建对话
              </Button>
            )}
          </Flex>
        )}
      </DialogFrame>
    </>
  );
}
