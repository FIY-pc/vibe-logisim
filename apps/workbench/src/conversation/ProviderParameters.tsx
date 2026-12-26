import { useEffect, useMemo, useRef, useState } from "react";
import { Flex, Select } from "@radix-ui/themes";
import { ChevronRight, RotateCcw } from "lucide-react";
import { IconButton, Text, TextField } from "../design/ui";
import {
  messagesDefaultOutput,
  resolveParameters,
  type ModelSpecs,
} from "../../../../packages/agent-runtime/src/models/parameters.mts";
import { budgetValue } from "../../../../packages/agent-runtime/src/models/choice.mts";
import type { ProviderConfiguration } from "./ProviderSettings";
import { ReasoningField, type ReasoningChoice } from "./RuntimeReasoning";

export function useModelSpecs(
  request: <T>(method: string, args?: unknown) => Promise<T>,
  form: ProviderConfiguration,
  catalogVersion: number,
) {
  const baseUrl = form.baseUrl.trim();
  const model = form.model.trim();
  const { id, api, apiKey, contextWindow, maxOutput, effort } = form;
  // Only an opaque identity is retained alongside results. A reply for an
  // earlier credential must never supply the next account's controls.
  const scope = useMemo(() => Symbol(), [id, baseUrl, api, apiKey, model]);
  const [lookup, setLookup] = useState<{
    scope: symbol;
    specs: ModelSpecs | null;
  }>();
  const send = useRef(request);
  useEffect(() => {
    send.current = request;
  }, [request]);
  useEffect(() => {
    if (!baseUrl || !model) return;
    let current = true;
    void send
      .current<ModelSpecs | null>("modelParameters", {
        id,
        baseUrl,
        api,
        apiKey,
        model,
        effort,
        contextWindow,
        maxOutput,
      })
      .catch(() => null)
      .then((specs) => {
        if (current) setLookup({ scope, specs });
      });
    return () => {
      current = false;
    };
  }, [scope, catalogVersion, contextWindow, maxOutput, effort]);
  if (!baseUrl || !model) return null;
  return lookup?.scope === scope ? lookup.specs : undefined;
}

const tokens = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 2,
});
const count = new Intl.NumberFormat("en");
export function ProviderParameters({
  form,
  update,
  disabled,
  container,
  specs,
  reasoning,
}: {
  form: ProviderConfiguration;
  update: (values: Partial<ProviderConfiguration>) => void;
  disabled: boolean;
  container?: HTMLElement;
  specs: ModelSpecs | null | undefined;
  reasoning?: ReasoningChoice;
}) {
  const [expanded, setExpanded] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const unavailable = reasoning?.unavailable;
  useEffect(() => {
    if (unavailable) setExpanded(true);
  }, [unavailable]);
  const auto = resolveParameters({}, specs);
  const actual = resolveParameters(form, specs);
  const manual =
    form.contextWindow != null ||
    form.maxOutput != null ||
    form.vision != null ||
    form.effort !== "none";
  const known = [specs?.contextWindow, specs?.maxOutput, specs?.vision].filter(
    (v) => v != null,
  ).length;
  const partial =
    known > 0 ||
    specs?.maxInput != null ||
    (specs?.reasoningControl && specs.reasoningControl.kind !== "none");
  const mode = unavailable
    ? form.effort.startsWith("budget:") &&
      specs?.reasoningControl?.kind === "budget"
      ? "请调整思考预算"
      : "请重新选择思考方式"
    : manual
      ? "自定义"
      : null;
  const match =
    known === 3 ? "自动匹配" : partial ? "部分匹配" : "未匹配，使用默认值";
  const budget = form.contextWindow == null && specs?.contextWindow == null;
  const messagesDefault =
    form.api === "anthropic-messages"
      ? Math.min(
          messagesDefaultOutput(budgetValue(form.effort)),
          auto.maxOutput ?? Infinity,
          actual.contextWindow,
        )
      : undefined;
  const output = form.maxOutput == null ? messagesDefault : actual.maxOutput;
  const summary = [
    (budget ? "上下文暂按 " : "上下文 ") + tokens.format(actual.contextWindow),
    actual.maxInput && "输入上限 " + tokens.format(actual.maxInput),
    output != null
      ? "输出 " + tokens.format(output)
      : actual.maxOutput != null
        ? "输出上限 " + tokens.format(actual.maxOutput)
        : "输出由服务决定",
    form.vision == null ? null : actual.vision ? "图片已开启" : "图片已关闭",
  ].filter(Boolean);
  return (
    <div className="provider-parameters">
      <Flex gap="2" align="center">
        <button
          ref={trigger}
          type="button"
          className="provider-parameters-trigger"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronRight size={15} aria-hidden="true" />
          <Text className="provider-parameters-label" weight="medium">
            模型参数
          </Text>
          {mode && <Text color="gray">{mode}</Text>}
          {specs !== undefined && (
            <Text className="provider-parameters-summary">
              {summary.map((item) => (
                <span key={String(item)}>{item}</span>
              ))}
            </Text>
          )}
        </button>
        {expanded && manual && (
          <IconButton
            type="button"
            variant="ghost"
            color="gray"
            aria-label="重置模型参数"
            data-tip="重置模型参数"
            disabled={disabled}
            onClick={() => {
              update({
                contextWindow: undefined,
                maxOutput: undefined,
                vision: undefined,
                effort: "none",
              });
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <RotateCcw size={15} />
          </IconButton>
        )}
      </Flex>
      {expanded && (
        <Flex direction="column" gap="3" className="provider-parameters-body">
          <Text kind="meta" color="gray">
            {specs === undefined
              ? "正在读取模型规格…"
              : [match, specs?.source].filter(Boolean).join(" · ")}
          </Text>
          <div className="provider-parameter-grid">
            <Text as="label" className="ai-settings-field">
              上下文窗口
              <TextField.Root
                aria-label="上下文窗口"
                type="number"
                min={1}
                step={1}
                disabled={disabled}
                value={form.contextWindow ?? ""}
                placeholder={
                  specs?.contextWindow
                    ? "自动 · " + count.format(auto.contextWindow)
                    : "上下文暂按 · " + count.format(auto.contextWindow)
                }
                onChange={(e) =>
                  update({
                    contextWindow:
                      e.target.value === ""
                        ? undefined
                        : Number(e.target.value),
                  })
                }
              />
            </Text>
            <Text as="label" className="ai-settings-field">
              最大输出 token
              <TextField.Root
                aria-label="最大输出 token"
                type="number"
                min={1}
                step={1}
                disabled={disabled}
                value={form.maxOutput ?? ""}
                placeholder={
                  messagesDefault != null
                    ? "默认 · " + count.format(messagesDefault)
                    : auto.maxOutput != null
                      ? "上限 · " + count.format(auto.maxOutput)
                      : "由服务决定"
                }
                onChange={(e) => {
                  update({
                    maxOutput:
                      e.target.value === ""
                        ? undefined
                        : Number(e.target.value),
                  });
                }}
              />
            </Text>
            <Flex direction="column" gap="2">
              <Text>图片输入</Text>
              <Select.Root
                disabled={disabled}
                value={
                  form.vision == null ? "auto" : form.vision ? "on" : "off"
                }
                onValueChange={(value) =>
                  update({
                    vision: value === "auto" ? undefined : value === "on",
                  })
                }
              >
                <Select.Trigger aria-label="图片输入" />
                <Select.Content container={container}>
                  <Select.Item value="auto">
                    {specs?.vision == null
                      ? "自动 · 图片支持未知"
                      : auto.vision
                        ? "自动 · 开启"
                        : "自动 · 关闭"}
                  </Select.Item>
                  <Select.Item value="on" disabled={specs?.vision === false}>
                    {specs?.vision === false ? "开启（不可用）" : "开启"}
                  </Select.Item>
                  <Select.Item value="off">关闭</Select.Item>
                </Select.Content>
              </Select.Root>
            </Flex>
            {reasoning && (
              <ReasoningField
                choice={reasoning}
                change={(effort) => update({ effort })}
                container={container}
                disabled={disabled}
              />
            )}
          </div>
          <Text as="label" className="ai-settings-field">
            服务名称
            <TextField.Root
              disabled={disabled}
              value={form.name}
              onChange={(e) => update({ name: e.target.value })}
              placeholder="可选，用于区分服务"
            />
          </Text>
        </Flex>
      )}
    </div>
  );
}
