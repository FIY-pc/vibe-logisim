import {
  displayDefinition,
  displayLabel,
  CUSTOM_PANEL_KEYWORDS,
  isDisplay,
  isDisplayCircuit,
} from "../display/device";
import { vramScreens } from "../display/vram";
import { mouseIndex } from "../peripherals/mouse";
import { Text } from "../design/ui";
import { Command } from "cmdk";
import { useMemo, useState } from "react";

import { CommandButton, CommandSearch } from "../shared/command";
import type { Circuit, Document } from "../shared/types";
import { DialogFrame, DialogBody } from "../shared/Dialog";
const names: Record<string, string> = {
  Register: "寄存器",
  Tunnel: "隧道",
  Pin: "引脚",
  Probe: "探针",
  Clock: "时钟",
  Multiplexer: "多路选择器",
  Splitter: "分线器",
  ROM: "只读存储器",
  RAM: "存储器",
  Button: "按钮",
  Constant: "常量",
  Adder: "加法器",
  Comparator: "比较器",
  Text: "文字",
};
function findItems(
  mode: "circuit" | "component",
  doc: Document,
  circuit: Circuit,
) {
  const mice = mouseIndex(doc, circuit.components);
  return mode === "circuit"
    ? doc.circuits
        .filter((c) => !isDisplayCircuit(c))
        .map((c) => ({
          id: c.name,
          label: c.name,
          detail: "",
          search: "",
          circuit: c.name,
          component: undefined,
        }))
    : circuit.components.flatMap((c) => {
        const mouse = mice.byId.get(c.id);
        if (mouse && mouse.x.id !== c.id) return [];
        const panel = isDisplay(c);
        const memory = panel && displayDefinition(c)?.vram;
        const name = panel
          ? displayLabel(c)
          : mouse
            ? "鼠标输入"
            : names[c.name] || c.name;
        const label =
          mouse?.data.label || c.attributes.label || c.attributes.text || name;
        const position = `${c.location.x}, ${c.location.y}`;
        return [
          {
            id: c.id,
            label,
            detail: label === name ? position : `${name} · ${position}`,
            search: mouse
              ? "Mouse Pointer"
              : memory
                ? [
                    vramScreens[memory.kind].name,
                    vramScreens[memory.kind].keywords,
                  ].join(" ")
                : panel
                  ? [c.name, CUSTOM_PANEL_KEYWORDS].join(" ")
                  : c.name,
            circuit: circuit.name,
            component: c.id,
          },
        ];
      });
}

// cmdk sorts the mounted nodes. Replacing a search can bring back results
// that were unmounted, so order the matches before selecting the first row.
function matches(items: ReturnType<typeof findItems>, text: string) {
  const query = text.toLocaleLowerCase().trim();
  if (!query) return items;
  const terms = query.split(/\s+/);
  type Item = (typeof items)[number];
  const exact: Item[] = [],
    prefix: Item[] = [],
    rest: Item[] = [];
  for (const item of items) {
    const label = item.label.toLocaleLowerCase();
    const haystack = [label, item.detail, item.search]
      .join(" ")
      .toLocaleLowerCase();
    if (!terms.every((term) => haystack.includes(term))) continue;
    if (label === query) exact.push(item);
    else if (label.startsWith(query)) prefix.push(item);
    else rest.push(item);
  }
  return [...exact, ...prefix, ...rest];
}

export function FindDialog({
  mode,
  doc,
  circuit,
  onChoose,
  onClose,
}: {
  mode: "component" | "circuit";
  doc: Document;
  circuit: Circuit;
  onChoose: (circuit: string, component?: string) => void;
  onClose: () => void;
}) {
  const title = mode === "circuit" ? "查找电路" : "查找元件";
  const placeholder = mode === "circuit" ? "电路名称" : "元件名称或标签";
  const [query, setQuery] = useState("");
  const items = useMemo(
    () => findItems(mode, doc, circuit),
    [mode, doc, circuit],
  );
  const results = matches(items, query);
  return (
    <DialogFrame
      title={title}
      onClose={onClose}
      className="find-dialog"
      maxWidth="560px"
      align="start"
    >
      <DialogBody>
        <Command label={title} shouldFilter={false}>
          <CommandSearch
            value={query}
            onValueChange={setQuery}
            data-autofocus
            aria-label={placeholder}
            placeholder={placeholder}
          />
          <Command.List className="command-list find-results" label={title}>
            {results.map((item) => (
              <Command.Item
                asChild
                key={item.id}
                value={item.id}
                onSelect={() => {
                  onChoose(item.circuit, item.component);
                  onClose();
                }}
              >
                <CommandButton variant="ghost" color="gray">
                  <Text>{item.label}</Text>
                  <Text color="gray">{item.detail}</Text>
                </CommandButton>
              </Command.Item>
            ))}
            <Command.Empty>
              <Text as="p" color="gray">
                没有匹配的结果
              </Text>
            </Command.Empty>
          </Command.List>
        </Command>
      </DialogBody>
    </DialogFrame>
  );
}
