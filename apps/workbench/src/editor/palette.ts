import type { CatalogGroup, CatalogTool, XmlNode } from "../shared/types";
import { componentLabels, libraryLabels } from "./componentLabels";

/** A palette choice may specialize a native tool without renaming its factory. */
export const paletteKey = (tool: CatalogTool | null) =>
  tool && JSON.stringify([tool.library, tool.name, tool.pinRole]);

export function catalogGroup(group: XmlNode): CatalogGroup {
  const { id, name, label } = group.attributes;
  const builtin = id && libraryLabels[name];
  return {
    id,
    label: builtin || label,
    tools: group.children.flatMap<CatalogTool>(({ attributes }) => {
      const tool = {
        ...attributes,
        name: attributes.name,
        label:
          (builtin && componentLabels[attributes.name]) || attributes.label,
        nativeLabel: attributes.label,
        library: id,
      };
      if (id && name === "Wiring" && tool.name === "Pin") {
        return [
          { ...tool, pinRole: "input", label: "输入引脚" },
          { ...tool, pinRole: "output", label: "输出引脚" },
        ];
      }
      return [tool];
    }),
  };
}
