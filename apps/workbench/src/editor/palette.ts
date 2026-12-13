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
  tool && JSON.stringify([tool.library, tool.name, tool.pinRole]);

export function catalogGroup(
  doc: Pick<Document, "libraries">,
  group: XmlNode,
): CatalogGroup {
  const { id, label } = group.attributes;
  const descriptor = libraryDescriptor(doc, id);
  const builtin = builtinName(descriptor);
  return {
    id,
    label: builtin
      ? libraryLabels[builtin]
      : label + externalSuffix(id, descriptor),
    tools: group.children.flatMap<CatalogTool>(({ attributes }) => {
      const tool = {
        ...attributes,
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
