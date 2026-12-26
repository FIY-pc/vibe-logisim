import { effortLabel, type Reasoning } from "./ReasoningScale";
import { QuickReasoning, choiceLabel } from "./RuntimeReasoning";
import type { ReasoningControl } from "../../../../packages/agent-runtime/src/models/parameters.mts";
import { Button, IconButton, TextField, Text, Heading } from "../design/ui";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  RotateCcw,
  RefreshCw,
  Search,
} from "lucide-react";
import { Callout, Flex, Popover, Tooltip } from "@radix-ui/themes";
import { Command } from "cmdk";
import { CommandButton, CommandSearch } from "../shared/command";
import { preventComposingDismiss } from "../shared/shortcuts";

export interface ModelOption {
  model: string;
  name?: string;
  label?: string;
  description?: string;
  defaultEffort?: string | null;
  reasoning?: ReasoningControl;
  metadata?: {
    contextWindow?: number;
    vision?: boolean;
    source?: string;
    toolCall?: boolean;
    status?: string;
  };
}
export interface ModelListResult {
  models: ModelOption[];
  warning?: string | null;
}
const descriptions: Record<string, string> = {
  "Our most capable model for complex, demanding work.":
    "适合复杂、要求较高的任务。",
  "Reliable agentic workhorse for everyday tasks.": "适合日常构建与持续协作。",
  "Balanced agentic coding model for everyday work.":
    "兼顾日常任务的能力与效率。",
  "Fast and affordable agentic coding model.": "适合希望较快完成的日常任务。",
  "Proven previous-generation model for coding and general work.":
    "适用于构建与通用任务的上一代模型。",
};
interface ModelPickerProps {
  scope: string;
  openModelsRef?: Ref<() => void>;
  reasoning?: Reasoning;
  composer?: RefObject<HTMLTextAreaElement | null>;
  title?: string;
  placement?: "top" | "bottom";
  model: string | null;
  name?: string;
  disabled: boolean;
  busy: boolean;
  configurationError?: string;
  allowCustom?: boolean;
  load: (refresh: boolean) => Promise<ModelListResult>;
  select: (model: ModelOption) => Promise<void>;
}

export function ModelPicker(props: ModelPickerProps) {
  // A service/conversation change also resets pending selection and recent models.
  return <ScopedModelPicker key={props.scope} {...props} />;
}

function ScopedModelPicker({
  openModelsRef,
  reasoning,
  composer,
  title,
  placement,
  model,
  name,
  disabled,
  busy,
  configurationError,
  allowCustom = false,
  load,
  select,
}: ModelPickerProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState("");
  const focusComposer = useRef(false);
  const panel = useRef<HTMLDivElement>(null);
  const label = name || model || "选择模型";
  const level = reasoning?.current;
  const reset = reasoning?.reset;
  const depth =
    reasoning &&
    level &&
    (reasoning.options.find((o) => o.value === level)?.label ??
      (reasoning.control ? choiceLabel(level) : effortLabel(level)));
  const compact =
    !!reasoning &&
    (reasoning.options.length > 0 ||
      !!reasoning.reset ||
      reasoning.control?.kind === "budget");
  const quick = compact && !browsing;
  const container =
    trigger.current?.closest<HTMLDialogElement>("dialog[open]") ?? undefined;
  const finish = () => {
    focusComposer.current = true;
    setOpen(false);
  };
  const toggle = (next: boolean) => {
    if (saving) return;
    if (next) {
      setBrowsing(!compact);
      setError("");
      focusComposer.current = false;
    }
    setOpen(next);
  };
  useImperativeHandle(openModelsRef, () => () => {
    if (disabled || saving || busy) return;
    toggle(true);
    setBrowsing(true);
  });
  const focusControl = () => {
    const target = panel.current;
    const field = quick
      ? (target?.querySelector<HTMLElement>('[role="slider"], input') ??
        target?.querySelector<HTMLElement>('[aria-pressed="true"]') ??
        target?.querySelector<HTMLElement>("[aria-pressed]") ??
        target?.querySelector<HTMLElement>(".ai-reset-effort"))
      : target?.querySelector("input");
    field?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (open && quick) focusControl();
  }, [open, quick]);
  const chooseDepth = async (value: string) => {
    if (!reasoning || busy || saving) return;
    setSaving(true);
    setError("");
    try {
      if (value !== level) await reasoning.select(value);
      finish();
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Popover.Root modal open={open} onOpenChange={toggle}>
      <Popover.Trigger>
        <Button
          ref={trigger}
          type="button"
          variant="ghost"
          color="gray"
          className="ai-model-trigger"
          aria-label={[
            "选择模型",
            name || model,
            depth && "思考深度" + depth,
            reasoning?.unavailable && "不可用",
          ]
            .filter(Boolean)
            .join("，")}
          data-tip={title || (compact ? "模型和思考深度" : "选择模型")}
          disabled={disabled || saving}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              toggle(true);
            }
          }}
        >
          <span className="ai-choice-name">{label}</span>
          {depth && (
            <span className="ai-effort-name">
              {depth}
              {reasoning?.unavailable && "（不可用）"}
            </span>
          )}
          <ChevronDown size={15} aria-hidden />
        </Button>
      </Popover.Trigger>
      {open && (
        <Popover.Content
          ref={panel}
          container={container}
          className={"ai-model-popover" + (quick ? " ai-quick-choice" : "")}
          side={placement ?? "top"}
          align="start"
          width={quick ? "296px" : "328px"}
          aria-label="模型和思考深度"
          aria-busy={saving}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            focusControl();
          }}
          onCloseAutoFocus={(event) => {
            if (!focusComposer.current || !composer?.current?.isConnected)
              return;
            event.preventDefault();
            composer.current.focus({ preventScroll: true });
          }}
          onEscapeKeyDown={(event) => {
            preventComposingDismiss(event);
            if (saving) event.preventDefault();
            if (!event.defaultPrevented && browsing && compact) {
              event.preventDefault();
              setBrowsing(false);
            }
          }}
          onInteractOutside={(event) => {
            if (saving) event.preventDefault();
          }}
        >
          {quick ? (
            <>
              <div className="ai-quick-header">
                <Button
                  type="button"
                  variant="ghost"
                  color="gray"
                  className="ai-model-trigger"
                  aria-label="切换模型"
                  disabled={saving}
                  onClick={() => setBrowsing(true)}
                >
                  <span className="ai-choice-name">{label}</span>
                  <ChevronRight size={15} />
                </Button>
                {reset && !reasoning.unavailable && (
                  <IconButton
                    className="ai-reset-effort"
                    color="gray"
                    variant="ghost"
                    type="button"
                    aria-label={reset.label}
                    data-tip={reset.label}
                    disabled={saving || (busy && "value" in reset)}
                    onClick={() => {
                      if ("value" in reset)
                        return void chooseDepth(reset.value);
                      reset.run();
                      finish();
                    }}
                  >
                    <RotateCcw size={15} />
                  </IconButton>
                )}
              </div>
              <QuickReasoning
                key={model}
                reasoning={reasoning}
                choose={chooseDepth}
                disabled={saving || busy}
              />
              {error && (
                <Text role="alert" color="red">
                  {error}
                </Text>
              )}
            </>
          ) : (
            <ModelDialog
              container={container}
              back={compact ? () => setBrowsing(false) : undefined}
              saving={saving}
              setSaving={setSaving}
              model={model}
              recent={recent}
              busy={busy}
              configurationError={configurationError}
              allowCustom={allowCustom}
              load={load}
              select={async (choice) => {
                await select(choice);
                setRecent((previous) =>
                  [
                    choice.model,
                    ...previous.filter((id) => id !== choice.model),
                  ].slice(0, 5),
                );
              }}
              onClose={compact ? () => setBrowsing(false) : finish}
            />
          )}
        </Popover.Content>
      )}
    </Popover.Root>
  );
}
function ModelDialog({
  back,
  container,
  saving,
  setSaving,
  model,
  recent,
  busy,
  configurationError,
  allowCustom,
  load,
  select,
  onClose,
}: {
  back?: () => void;
  container?: HTMLElement;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  model: string | null;
  recent: string[];
  busy: boolean;
  configurationError?: string;
  allowCustom: boolean;
  load: (refresh: boolean) => Promise<ModelListResult>;
  select: (model: ModelOption) => Promise<void>;
  onClose: () => void;
}) {
  useLayoutEffect(() => {
    search.current?.focus();
  }, []);
  const search = useRef<HTMLInputElement>(null);
  const [models, setModels] = useState<ModelOption[]>([]),
    [query, setQuery] = useState(""),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const epoch = useRef(0);
  const reload = async (refresh: boolean) => {
    const current = ++epoch.current;
    setLoading(true);
    setError("");
    try {
      const result = await load(refresh);
      if (current !== epoch.current) return;
      setModels(result.models);
      setError(
        result.warning ||
          (result.models.length ? "" : "当前连接没有返回模型。"),
      );
    } catch (e) {
      if (current === epoch.current)
        setError(`无法读取模型：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (current === epoch.current) setLoading(false);
    }
  };
  useEffect(() => {
    void reload(false);
    return () => {
      epoch.current++;
    };
  }, []);
  const chosen = model;
  const rank = (entry: ModelOption) =>
    entry.model === chosen
      ? -2
      : recent.includes(entry.model)
        ? recent.indexOf(entry.model)
        : 100;
  const available =
    model && !models.some((entry) => entry.model === model)
      ? [{ model }, ...models]
      : models;
  const entries = [...available]
    .sort((a, b) => rank(a) - rank(b))
    .filter((entry) =>
      `${entry.model} ${entry.name || entry.label || ""}`
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
    );
  const choose = async (entry: ModelOption) => {
    if (saving || busy) return;
    setSaving(true);
    setError("");
    try {
      await select(entry);
      onClose();
    } catch (e) {
      setError(`未能更改：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Flex direction="column" gap="2" className="ai-model-content">
      <Flex align="center" gap="2">
        {back && (
          <IconButton
            type="button"
            aria-label="返回"
            variant="ghost"
            color="gray"
            disabled={saving}
            onClick={back}
          >
            <ArrowLeft size={16} />
          </IconButton>
        )}
        <Heading as="h2" kind="section" style={{ flex: 1 }}>
          选择模型
        </Heading>
        <IconButton
          type="button"
          color="gray"
          variant="ghost"
          aria-label="刷新模型列表"
          data-tip="刷新模型列表"
          disabled={loading || saving || busy}
          onClick={() => void reload(true)}
        >
          <RefreshCw size={16} />
        </IconButton>
      </Flex>
      <Command label="选择模型" loop shouldFilter={false}>
        <CommandSearch
          value={query}
          onValueChange={setQuery}
          inputRef={search}
          aria-label="搜索模型"
          placeholder={allowCustom ? "搜索或输入模型 ID" : "搜索模型"}
          autoComplete="off"
          disabled={saving}
        >
          <TextField.Slot>
            <Search size={16} />
          </TextField.Slot>
        </CommandSearch>
        {loading && (
          <Text role="status" color="gray">
            正在更新…
          </Text>
        )}
        <Command.List
          className="command-list ai-model-list"
          label="当前服务的模型"
        >
          {entries.map((entry) => {
            const info = entry.metadata;
            const detail = [
              info?.contextWindow
                ? `${new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(info.contextWindow)} 上下文`
                : null,
              info?.vision ? "图片输入" : null,
            ]
              .filter(Boolean)
              .join(" · ");
            const description = info
              ? ""
              : entry.description
                ? descriptions[entry.description] || entry.description
                : "";
            return (
              <Tooltip
                container={container}
                key={entry.model}
                content={[
                  entry.model,
                  info?.source ? `资料来源：${info.source}` : null,
                  info?.toolCall === false ? "目录标记不支持工具调用" : null,
                  info?.status ? "目录标记已弃用" : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <Command.Item
                  asChild
                  value={entry.model}
                  disabled={busy || saving}
                  onSelect={() => void choose(entry)}
                >
                  <CommandButton
                    variant={entry.model === chosen ? "soft" : "ghost"}
                    color={entry.model === chosen ? undefined : "gray"}
                    className="ai-model-option"
                    aria-current={entry.model === chosen ? "true" : undefined}
                    disabled={busy || saving}
                  >
                    <Flex as="span" direction="column" gap="1" minWidth="0">
                      <Text weight="medium">
                        {entry.name || entry.label || entry.model}
                      </Text>
                      {description && (
                        <Text kind="meta" color="gray">
                          {description}
                        </Text>
                      )}
                      {detail && (
                        <Text kind="meta" color="gray">
                          {detail}
                        </Text>
                      )}
                    </Flex>
                    {entry.model === chosen && <Check size={16} />}
                  </CommandButton>
                </Command.Item>
              </Tooltip>
            );
          })}
          {!entries.length && query.trim() && allowCustom && (
            <Command.Item
              asChild
              value={query.trim()}
              disabled={busy || saving}
              onSelect={() => void choose({ model: query.trim() })}
            >
              <CommandButton
                variant="ghost"
                color="gray"
                disabled={busy || saving}
              >
                使用模型 ID：{query.trim()}
              </CommandButton>
            </Command.Item>
          )}
          {!entries.length && !loading && !(allowCustom && query.trim()) && (
            <Text color="gray">没有找到这个模型</Text>
          )}
        </Command.List>
      </Command>
      {(configurationError ||
        (!loading &&
          models.length > 0 &&
          model &&
          !models.some((entry) => entry.model === model))) && (
        <Text as="p">{configurationError || "当前模型尚未出现在列表中。"}</Text>
      )}
      {busy && <Text as="p">回答进行中，完成或停止后可以切换模型。</Text>}
      {error && (
        <Callout.Root color="red" role="alert">
          <Callout.Text>{error}</Callout.Text>
        </Callout.Root>
      )}
    </Flex>
  );
}
