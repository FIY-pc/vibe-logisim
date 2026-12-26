import { useId, useRef, useState } from "react";
import { Flex, Popover } from "@radix-ui/themes";
import { Check, ChevronDown } from "lucide-react";
import { ActionRow, Button, Text, TextField } from "../design/ui";
import { isComposing, preventComposingDismiss } from "../shared/shortcuts";

interface ProviderModelInputProps {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  load: () => Promise<string[]>;
  canLoad: boolean;
}

// Long names wrap once Radix has positioned the list at the field's width.
function revealOption(node: HTMLButtonElement | null) {
  if (!node) return;
  const frame = requestAnimationFrame(() =>
    node.scrollIntoView({ block: "nearest" }),
  );
  return () => cancelAnimationFrame(frame);
}

/** The input is the model to save. Browsing suggestions never changes it. */
export function ProviderModelInput({
  value,
  disabled,
  onChange,
  load,
  canLoad,
}: ProviderModelInputProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [catalog, setCatalog] = useState<
    "idle" | "loading" | "error" | string[]
  >("idle");
  const [popup, setPopup] = useState<{
    browsing: boolean;
    cursor?: number;
  } | null>(null);
  const models = Array.isArray(catalog) ? catalog : [];
  const query = value.trim().toLowerCase();
  const filtered = models.filter((name) => name.toLowerCase().includes(query));
  const matches =
    popup?.browsing && (!filtered.length || models.includes(value))
      ? models
      : filtered;
  const count = matches.length;
  const loading = catalog === "loading";
  const expanded = !disabled && canLoad && !!popup && (loading || count > 0);
  const active =
    popup?.cursor === undefined || !count
      ? -1
      : ((popup.cursor % count) + count) % count;
  const visibleIndex =
    active >= 0 ? active : Math.max(0, matches.indexOf(value));
  const retry =
    catalog === "error" || (Array.isArray(catalog) && !models.length);
  // Keep feedback in place on blur so the next button doesn't move between
  // pointer-down and click when the user saves a custom name.
  const hint = retry
    ? catalog === "error"
      ? "读取模型列表失败，可以直接填写模型名。"
      : "接口没有提供模型列表，可以直接填写模型名。"
    : models.length && !filtered.length
      ? "没有匹配项，将使用输入的名称。"
      : "";

  // Focus starts the first request for this source. Clicks also fire after
  // focus, so they only reopen the list. Late replies never move focus.
  async function readModels() {
    setCatalog("loading");
    try {
      setCatalog([...new Set(await load())]);
    } catch {
      setCatalog("error");
    }
  }

  function browse() {
    input.current?.focus();
    if (canLoad && !disabled) setPopup({ browsing: true });
  }

  function choose(model: string) {
    input.current?.focus();
    setPopup(null);
    onChange(model);
  }

  return (
    <Popover.Root open={expanded} onOpenChange={() => setPopup(null)}>
      <Popover.Anchor virtualRef={anchor} />
      <div ref={anchor} onClick={browse}>
        <TextField.Root
          ref={input}
          required
          role="combobox"
          aria-label="模型"
          aria-expanded={expanded}
          aria-autocomplete="list"
          aria-controls={expanded ? listId : undefined}
          aria-activedescendant={
            expanded && active >= 0 ? `${listId}-${active}` : undefined
          }
          aria-describedby={hint ? `${listId}-hint` : undefined}
          disabled={disabled}
          value={value}
          placeholder="选择或输入模型名称"
          autoComplete="off"
          spellCheck={false}
          onFocus={() => {
            if (!canLoad || disabled) return;
            setPopup({ browsing: true });
            if (catalog === "idle") void readModels();
          }}
          onChange={(event) => {
            onChange(event.target.value);
            setPopup(
              document.activeElement === event.currentTarget
                ? { browsing: false }
                : null,
            );
          }}
          onBlur={() => setPopup(null)}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) return;
            if (event.key === "Enter") {
              event.preventDefault();
              if (expanded && active >= 0) choose(matches[active]);
              else setPopup(null);
            } else if (
              canLoad &&
              (event.key === "ArrowDown" || event.key === "ArrowUp")
            ) {
              event.preventDefault();
              const down = event.key === "ArrowDown";
              if (!expanded)
                setPopup({ browsing: true, cursor: down ? 0 : -1 });
              else
                setPopup({
                  browsing: popup.browsing,
                  cursor: (popup.cursor ?? (down ? -1 : 0)) + (down ? 1 : -1),
                });
            } else if (
              popup &&
              ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
            ) {
              setPopup({ browsing: popup.browsing });
            }
          }}
        >
          <TextField.Slot
            side="right"
            aria-hidden="true"
            onMouseDown={(event) => event.preventDefault()}
          >
            <ChevronDown size={16} />
          </TextField.Slot>
        </TextField.Root>
      </div>
      <Popover.Content
        container={
          input.current?.closest<HTMLDialogElement>("dialog[open]") ?? undefined
        }
        id={listId}
        role="listbox"
        aria-label="接口提供的模型"
        aria-busy={loading}
        className="provider-model-list"
        sideOffset={4}
        hideWhenDetached
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={preventComposingDismiss}
        onInteractOutside={(event) => {
          if (anchor.current?.contains(event.target as Node))
            event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
      >
        {loading && (
          <Text as="div" role="status" color="gray" m="2">
            正在读取模型列表…
          </Text>
        )}
        {expanded &&
          matches.map((model, index) => (
            <ActionRow
              type="button"
              role="option"
              tabIndex={-1}
              key={model}
              id={`${listId}-${index}`}
              aria-selected={model === value}
              variant={active === index ? "soft" : "ghost"}
              color={active === index ? undefined : "gray"}
              ref={visibleIndex === index ? revealOption : undefined}
              onClick={() => choose(model)}
            >
              {model}
              {model === value && <Check aria-hidden="true" />}
            </ActionRow>
          ))}
      </Popover.Content>
      {hint && (
        <Flex align="center" gap="2" mt="1">
          <Text id={`${listId}-hint`} role="status" color="gray">
            {hint}
          </Text>
          {retry && (
            <Button
              type="button"
              variant="ghost"
              disabled={disabled || !canLoad}
              onClick={() => {
                browse();
                void readModels();
              }}
            >
              重试
            </Button>
          )}
        </Flex>
      )}
    </Popover.Root>
  );
}
