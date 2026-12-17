import { isDisplayCircuit } from "../display/device";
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
    tool.defaults,
    tool.display,
    tool.picture,
    tool.mouse,
  ]);

export function catalogGroup(
  doc: Pick<Document, "libraries">,
  group: XmlNode,
  preview?: "TTL",
): CatalogGroup {
  const { id, label } = group.attributes;
  const descriptor = libraryDescriptor(doc, id);
  const builtin = preview ?? builtinName(descriptor);
  const optional = builtin === "TTL" ? { builtin: "TTL" as const } : {};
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

/** Present native controls together. In compact imported files the I/O
 * library is projected privately and declared only by an actual drop. */
export function instrumentGroups(doc: Document, catalog: CatalogGroup[]) {
  const instrumentNames = ["Button", "LED", "Hex Digit Display"];
  const io = doc.libraries.find((l) => l.descriptor === "#I/O");
  const wiring = doc.libraries.find((l) => l.descriptor === "#Wiring");
  const source = io && catalog.find((g) => g.id === io.id);
  const probe =
    wiring &&
    catalog
      .find((g) => g.id === wiring.id)
      ?.tools.find((t) => t.name === "Probe");
  const tools: CatalogTool[] = [];
  for (const name of instrumentNames) {
    const part =
      source?.tools.find((t) => t.name === name) ??
      (!io
        ? {
            name,
            library: "",
            builtin: "I/O" as const,
            label: componentLabels[name],
          }
        : null);
    if (part)
      tools.push({
        ...part,
        label: name === "LED" ? "指示灯 LED" : part.label,
        keywords: "输入/输出 " + (name === "Button" ? "按键" : "显示"),
      });
  }
  if (probe)
    tools.splice(2, 0, {
      ...probe,
      label: "数字读数",
      keywords: "十进制 数值 显示 探针",
      defaults: { radix: "10unsigned", facing: "west" },
    });
  tools.push({
    library: "",
    name: "Display",
    label: "显示器",
    display: true,
    keywords: "屏幕 画面 图像 数字 文字 图形 Screen",
  });
  const matrix = source?.tools.find((part) => part.name === "DotMatrix");
  if (matrix || !io)
    tools.push({
      ...(matrix ?? {
        library: "",
        name: "DotMatrix",
        builtin: "I/O" as const,
      }),
      label: "图片显示器",
      picture: true,
      keywords: "图像 画面 照片 PNG X Y 坐标",
      defaults: { matrixcols: "4", matrixrows: "2", inputtype: "row" },
    });
  if (
    wiring &&
    catalog.find((g) => g.id === wiring.id)?.tools.some((t) => t.name === "Pin")
  )
    tools.push({
      name: "Pin",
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
    else if (libraryDescriptor(doc, group.id)?.startsWith("#"))
      native.push(group);
    else project.push({ ...group, section: "project" });
  }
  if (tools.length)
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
