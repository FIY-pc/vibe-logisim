import { useEffect, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { useConversation } from "../app/hooks";
import {
  isDraft,
  type CodexChoice,
  type Projection,
} from "../conversation/store";
import { Button } from "../design/ui";
import { ModelPicker } from "../conversation/ModelPicker";
import { effortLabel } from "../conversation/ReasoningScale";
type Model = {
  id: string;
  label: string;
  efforts: string[];
  defaultEffort: string | null;
};
type Catalog = {
  models: Model[];
  defaultModel: string | null;
  defaultEffort: string | null;
  editable: boolean;
};
const same = (a?: CodexChoice | null, b?: CodexChoice | null) =>
  a?.model === b?.model && a?.effort === b?.effort;

export function ModelControls({
  thread,
  composer,
  visible,
  recorded,
  open,
  idle,
}: {
  thread: Projection;
  composer: RefObject<HTMLTextAreaElement | null>;
  visible: boolean;
  recorded?: CodexChoice | null;
  open: () => void;
  idle: boolean;
}) {
  const { scope, link, choice, submitting } = thread;
  const blank = isDraft(thread);
  const [catalog, setCatalog] = useState<Catalog>();
  const [failure, setFailure] = useState("");
  const [retry, refresh] = useState(0);
  const update = useConversation((s) => s.updateProjection);
  const remember = useConversation((s) => s.rememberChoice);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    setFailure("");
    void invoke<Catalog>("codex_models", {
      scope,
      link: blank ? null : link,
    }).then(
      (data) => {
        if (!current) return;
        setCatalog(data);
        if (blank)
          update(scope, link, (t) => {
            const pick = t.choice?.next;
            if (!pick || !t.choice?.inherited || t.submitting) return {};
            const model = data.models.find((m) => m.id === pick.model);
            return model &&
              (pick.effort
                ? model.efforts.includes(pick.effort)
                : !model.efforts.length)
              ? {}
              : { choice: undefined };
          });
      },
      (err) => {
        if (current) setFailure(String(err));
      },
    );
    return () => {
      current = false;
    };
  }, [scope, link, blank, visible, retry, update]);

  const defaults = catalog?.defaultModel
    ? { model: catalog.defaultModel, effort: catalog.defaultEffort }
    : null;
  const saved = blank ? defaults : recorded;
  const current = choice?.next ?? saved;
  const model = catalog?.models.find((m) => m.id === current?.model);
  const name = model?.label || current?.model;
  const depth = current?.effort;
  const detail = [name, depth && effortLabel(depth)]
    .filter(Boolean)
    .join(" · ");
  const locked = !blank && (!idle || !!thread.queue?.length);
  const change = (next?: CodexChoice) => {
    if (submitting) return;
    const reset = !next || (!blank && same(next, recorded));
    update(scope, link, () => ({
      choice: reset ? undefined : { previous: recorded ?? null, next },
      error: "",
    }));
    if (blank || next) remember(scope, next);
  };

  if (!catalog && failure)
    return (
      <Button
        type="button"
        variant="ghost"
        color="gray"
        className="ai-model-trigger"
        aria-label="重新读取模型"
        data-tip={failure}
        onClick={() => refresh((v) => v + 1)}
      >
        <span>{detail || "重新读取模型"}</span>
        <RefreshCw size={14} />
      </Button>
    );
  if (!catalog)
    return (
      <span className="codex-loading-model" role="status">
        {detail || "读取模型…"}
      </span>
    );
  if (!catalog.editable && !blank) {
    // The last recorded settings can lag the owner. Route changes to the original conversation.
    const title =
      (detail ? "上次记录为" + detail + "，" : "") +
      "在 Codex 中调整模型和思考深度";
    return (
      <Button
        type="button"
        variant="ghost"
        color="gray"
        className="ai-model-trigger"
        aria-label={title}
        data-tip={title}
        onClick={open}
      >
        <span>{detail || "模型和思考深度"}</span>
        <ArrowUpRight size={14} />
      </Button>
    );
  }
  const reset = choice
    ? {
        label: blank ? "恢复 Codex 默认" : "沿用原对话设置",
        run: () => change(),
      }
    : undefined;
  return (
    <ModelPicker
      composer={composer}
      placement={blank ? "bottom" : "top"}
      scope={link}
      disabled={!!submitting || (locked && !choice)}
      busy={locked}
      title={locked ? "本轮结束后可调整" : "模型和思考深度"}
      model={current?.model ?? null}
      name={name || (blank ? "默认模型" : undefined)}
      reasoning={{
        current: depth ?? null,
        options: (model?.efforts ?? []).map((value) => ({
          value,
          label: effortLabel(value),
        })),
        reset,
        select: async (effort) => {
          if (model) change({ model: model.id, effort });
        },
      }}
      load={async (force) => {
        const data = force
          ? await invoke<Catalog>("codex_models", {
              scope,
              link: blank ? null : link,
            })
          : catalog;
        if (force) setCatalog(data);
        return {
          models: data.models.map((m) => ({ model: m.id, name: m.label })),
        };
      }}
      select={async (entry) => {
        const m = catalog.models.find((m) => m.id === entry.model);
        if (!m || current?.model === m.id) return;
        change({
          model: m.id,
          effort:
            depth && m.efforts.includes(depth)
              ? depth
              : (m.defaultEffort ?? m.efforts[0] ?? null),
        });
      }}
    />
  );
}
