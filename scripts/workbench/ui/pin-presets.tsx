import assert from "node:assert/strict";
import { act, useRef, useState } from "react";
import { verifyPartDrop } from "./part-drop";
import { createRoot } from "./themed-root";
import { differentPinout } from "../../../apps/workbench/src/editor/PartWarning";
import { ComponentPalette } from "../../../apps/workbench/src/editor/ComponentPalette";
import {
  catalogGroup,
  quickParts,
} from "../../../apps/workbench/src/editor/palette";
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
  const documentLibraries = {
    libraries: [
      { id: "7", descriptor: "#Wiring" },
      { id: "8", descriptor: "file#Wiring.circ" },
    ],
  };
  const wiring = catalogGroup(documentLibraries, group);
  for (const name of ["Subcircuits", "Custom", "Wiring"]) {
    const other = catalogGroup(documentLibraries, {
      ...group,
      attributes: { id: name === "Subcircuits" ? "" : "8", name, label: name },
    });
    assert.equal(other.tools.length, 1);
    assert.equal(other.tools[0].pinRole, undefined);
  }

  const custom = {
    id: "8",
    label: "Gates",
    tools: [{ name: "AND Gate", label: "AND Gate", library: "8" }],
  };
  assert.deepEqual(
    quickParts(documentLibraries, [custom, wiring]).map((t) => t.pinRole),
    ["input", "output"],
  );
  assert.equal(
    quickParts(
      { ...documentLibraries, libraries: [{ id: "8", descriptor: "#Gates" }] },
      [custom],
    ).at(0)?.library,
    "8",
  );
  const chip = {
    ...group,
    attributes: { id: "8", label: "TTL" },
    children: [
      { ...group.children[0], attributes: { name: "7402", label: "7402" } },
    ],
  };
  const builtIn = catalogGroup(doc, chip, "TTL");
  const external = catalogGroup(documentLibraries, chip);
  const otherDoc = { ...doc, ...documentLibraries };
  assert.equal(differentPinout(otherDoc, external.tools[0]), false);
  assert.equal(differentPinout(doc, builtIn.tools[0]), true);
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
    const field = element.querySelector("input")!;
    const press = async (key: string, isComposing = false) => {
      await act(async () => {
        field.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
            isComposing,
          }),
        );
      });
    };
    await press("Enter", true);
    assert.ok(!element.querySelector("[aria-pressed=true]"));
    await press("ArrowDown");
    assert.equal(document.activeElement?.textContent, "输出引脚");
    await press("Enter");
    assert.equal(placement!.tool?.pinRole, "output");
    assert.deepEqual(await search("Input Pin"), ["输入引脚"]);
    assert.deepEqual(await search("no such part"), []);
    assert.match(
      element.querySelector("[role=status]")?.textContent ?? "",
      /找不到/,
    );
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
    const selected: CatalogTool[] = [];
    const searchId = { current: null };
    let began = 0;
    const showChips = async (
      scope: string,
      loading: boolean,
      error?: string,
    ) => {
      await act(async () =>
        root.render(
          <ComponentPalette
            scope={scope}
            onBeginSearch={() => {
              began++;
            }}
            catalog={[external, loading ? { ...builtIn, tools: [] } : builtIn]}
            ttl={{
              error,
              loading,
              group: loading ? undefined : builtIn,
              load: () => {},
            }}
            inputRef={searchId}
            search="7402"
            onSearch={() => {}}
            shortcut="A"
            place={null}
            onSelect={(t) => selected.push(t)}
          />,
        ),
      );
    };
    const enter = async () => {
      const query = element.querySelector("input")!;
      query.focus();
      await act(async () => {
        query.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    };
    await showChips("A", true);
    await enter();
    assert.equal(began, 1);
    assert.deepEqual(selected, []);
    await showChips("B", false);
    assert.deepEqual(selected, []);
    await showChips("B", true);
    await enter();
    await showChips("B", false);
    assert.deepEqual(selected, [builtIn.tools[0]]);
    await showChips("B", true);
    await enter();
    element.querySelector("input")!.blur();
    await showChips("B", false);
    assert.equal(selected.length, 1);
    await showChips("B", true);
    await enter();
    await showChips("B", false, "unavailable");
    assert.equal(selected.length, 1);
    await enter();
    assert.equal(selected.length, 1);
    const chipTool = { name: "Cell", label: "Cell", library: "" };
    const cell = { ...doc.circuits[0], name: "Cell" };
    function Subcircuit({ definition }: { definition: typeof cell }) {
      placement = usePlacement(
        { ...doc, circuits: [doc.circuits[0], definition] },
        doc.circuits[0],
        chipTool,
      );
      return null;
    }
    await act(async () => root.render(<Subcircuit definition={cell} />));
    const before = placement!.template;
    assert(before);
    await act(async () =>
      root.render(<Subcircuit definition={{ ...cell, components: [] }} />),
    );
    assert(placement!.template);
    assert.notEqual(placement!.template, before);
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
  await verifyPartDrop(doc, wiring);
}
