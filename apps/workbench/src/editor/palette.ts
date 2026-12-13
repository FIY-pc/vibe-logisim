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
  tool && JSON.stringify([tool.library, tool.name, tool.pinRole, tool.builtin]);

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
