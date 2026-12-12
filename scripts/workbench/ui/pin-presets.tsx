import assert from "node:assert/strict";
import { act, useRef, useState } from "react";
import { createRoot } from "./themed-root";
import { ComponentPalette } from "../../../apps/workbench/src/shell/WorkspaceLayout";
import { catalogGroup } from "../../../apps/workbench/src/editor/palette";
import { usePlacement } from "../../../apps/workbench/src/editor/usePlacement";
import type {
  CatalogTool,
  Document,
  XmlNode,
} from "../../../apps/workbench/src/shared/types";

export async function verifyPinPresets(doc: Document) {
  const group: XmlNode = {
    tag: "group",
    attributes: { id: "7", name: "Wiring", label: "Wiring" },
    text: null,
    children: [
      {
        tag: "tool",
        attributes: { name: "Pin", label: "Pin" },
        text: null,
        children: [],
      },
    ],
  };
  const wiring = catalogGroup(group);
  for (const name of ["Subcircuits", "Custom"]) {
    const other = catalogGroup({
      ...group,
      attributes: { id: name === "Custom" ? "8" : "", name, label: name },
    });
    assert.equal(other.tools.length, 1);
    assert.equal(other.tools[0].pinRole, undefined);
  }

  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  let placement: ReturnType<typeof usePlacement>;
  function Palette({ query }: { query: string }) {
    const [tool, select] = useState<CatalogTool | null>(null);
    placement = usePlacement(doc, doc.circuits[0], tool);
    return (
      <ComponentPalette
        catalog={[wiring]}
        search={query}
        onSearch={() => {}}
        inputRef={useRef(null)}
        shortcut="A"
        place={tool}
        onSelect={select}
      />
    );
  }
  const search = async (query: string) => {
    await act(async () => root.render(<Palette query={query} />));
    return [...element.querySelectorAll(".palette button")].map(
      (b) => b.textContent,
    );
  };
  const choose = async (label: string) => {
    await act(async () =>
      element
        .querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
        .click(),
    );
    const selected = element.querySelectorAll(
      ".palette button[aria-pressed=true]",
    );
    assert.equal(selected.length, 1);
    assert.equal(selected[0].textContent, label);
    assert.equal(placement.tool?.name, "Pin");
    assert.equal(placement.tool.library, "7");
    assert.equal(placement.loading, false);
    return placement.attributes;
  };
  try {
    assert.deepEqual(await search("输出"), ["输出引脚"]);
    assert.deepEqual(await search("Input Pin"), ["输入引脚"]);
    assert.deepEqual(await search("Pin"), ["输入引脚", "输出引脚"]);
    assert.deepEqual(await choose("输出引脚"), {
      output: "true",
      facing: "west",
    });
    await act(async () => placement.rotate());
    assert.deepEqual(await choose("输入引脚"), {
      output: "false",
      facing: "east",
    });
    await act(async () => placement.change({ width: "8" }));
    assert.deepEqual(await choose("输出引脚"), {
      output: "true",
      facing: "north",
    });
    assert.deepEqual(await choose("输入引脚"), {
      output: "false",
      facing: "east",
      width: "8",
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
}
