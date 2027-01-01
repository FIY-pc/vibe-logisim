import {
  CUSTOM_PANEL_LABEL,
  CUSTOM_PANEL_KEYWORDS,
  isDisplayCircuit,
} from "../display/device";
import { vramScreens } from "../display/vram";
import type {
  CatalogGroup,
  CatalogTool,
  Document,
  XmlNode,
} from "../shared/types";
import {
  builtinName,
  libraryDescriptor,
  externalSuffix,
  componentLabels,
  libraryLabels,
} from "./componentLabels";

/** A palette choice may specialize a native tool without renaming its factory. */
export const paletteKey = (tool: CatalogTool | null) =>
  tool &&
  JSON.stringify([
    tool.library,
    tool.name,
    tool.pinRole,
    tool.builtin,
    tool.display,
    tool.vram,
    tool.mouse,
    tool.button,
  ]);

// Old palette terms still find the corresponding ordinary native tool.
function nativeSearchTerms(library: string | undefined, name: string) {
  if (library === "Wiring" && name === "Probe") return { keywords: "数字读数" };
  if (library === "I/O" && name === "LED") return { keywords: "指示灯 LED" };
  if (library === "I/O" && name === "Button") return { keywords: "按键" };
  return {};
}

export function catalogGroup(
  doc: Pick<Document, "libraries">,
  group: XmlNode,
  preview?: CatalogTool["builtin"],
): CatalogGroup {
  const { id, label } = group.attributes;
  const descriptor = libraryDescriptor(doc, id);
  const builtin = preview ?? builtinName(descriptor);
  // Keep the group identity stable across the first drop and its undo.
  const optional: Pick<CatalogGroup, "builtin"> =
    builtin === "TTL" || builtin === "I/O" ? { builtin } : {};
  return {
    id,
    ...optional,
    label: builtin
      ? libraryLabels[builtin]
      : label + externalSuffix(id, descriptor),
    tools: group.children.flatMap<CatalogTool>(({ attributes }) => {
      const tool = {
        ...attributes,
        ...optional,
        name: attributes.name,
        label:
          builtin && Object.hasOwn(componentLabels, attributes.name)
            ? componentLabels[attributes.name]
            : attributes.label,
        nativeLabel: attributes.label,
        ...nativeSearchTerms(builtin, attributes.name),
        library: id,
      };
      if (builtin === "Wiring" && tool.name === "Pin") {
        return [
          { ...tool, pinRole: "input", label: "输入引脚" },
          { ...tool, pinRole: "output", label: "输出引脚" },
        ];
      }
      return [tool];
    }),
  };
}

/** A shortcut must use the catalog's resolved library id, even in imported
 * files with custom numbering or an identically named external factory. */
export function quickParts(
  doc: Pick<Document, "libraries">,
  groups: CatalogGroup[],
) {
  const builtin = (name: string) =>
    groups.find((group) => libraryDescriptor(doc, group.id) === "#" + name)
      ?.tools ?? [];
  const wiring = builtin("Wiring");
  const gates = builtin("Gates");
  return [
    wiring.find((tool) => tool.pinRole === "input"),
    wiring.find((tool) => tool.pinRole === "output"),
    ...["NOT Gate", "AND Gate", "OR Gate", "XOR Gate"].map((name) =>
      gates.find((tool) => tool.name === name),
    ),
  ].filter((tool): tool is CatalogTool => !!tool);
}

/** Keep native controls in their libraries. Only tools with their own
 * peripheral behavior belong in the instruments group. */
export function instrumentGroups(doc: Document, catalog: CatalogGroup[]) {
  const wiring = doc.libraries.find((l) => l.descriptor === "#Wiring");
  const tools: CatalogTool[] = [
    {
      library: doc.libraries.find((l) => l.descriptor === "#I/O")?.id ?? "",
      name: "Button",
      label: "按钮",
      button: true,
      builtin: "I/O",
      keywords: "键盘 按键 键帽 热键 Keyboard Keycap",
    },
    {
      library: "",
      name: "Display",
      label: CUSTOM_PANEL_LABEL,
      display: true,
      keywords: CUSTOM_PANEL_KEYWORDS,
    },
    ...Object.values(vramScreens).map(({ label, name, keywords, initial }) => ({
      library: "",
      name,
      label,
      keywords,
      display: true,
      vram: initial.kind,
    })),
  ];
  if (
    wiring &&
    catalog
      .find((g) => g.id === wiring.id)
      ?.tools.some((t) => t.name === "Constant")
  )
    tools.push({
      name: "Constant",
      library: wiring.id,
      label: "鼠标输入",
      keywords: "鼠标 按键 坐标 Mouse Pointer X Y",
      mouse: true,
    });
  // Keep the original library groups intact.
  const native: CatalogGroup[] = [],
    extension: CatalogGroup[] = [],
    project: CatalogGroup[] = [];
  const internal = new Set(
    doc.circuits?.filter(isDisplayCircuit).map((c) => c.name),
  );
  for (const item of catalog) {
    const group =
      !item.id && internal.size
        ? { ...item, tools: item.tools.filter((t) => !internal.has(t.name)) }
        : item;
    if (group.builtin === "TTL")
      extension.push({ ...group, section: "extension" });
    else if (
      group.builtin === "I/O" ||
      libraryDescriptor(doc, group.id)?.startsWith("#")
    )
      native.push(group);
    else project.push({ ...group, section: "project" });
  }
  extension.push({
    id: "@instruments",
    section: "extension",
    label: "外设",
    tools,
  });
  return [
    ...native,
    ...extension.map((group) => ({
      ...group,
      tools: group.tools.map((tool) => ({ ...tool, extension: true })),
    })),
    ...project,
  ];
}
