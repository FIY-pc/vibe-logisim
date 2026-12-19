import assert from "node:assert/strict";
import { act } from "react";
import type { Workbench } from "../../../apps/workbench/src/app/createWorkbench";
import { handleShortcuts } from "../../../apps/workbench/src/app/keyboard";
import { WorkbenchProvider } from "../../../apps/workbench/src/app/provider";
import { currentView } from "../../../apps/workbench/src/app/view";
import { CanvasRegion } from "../../../apps/workbench/src/editor/CanvasRegion";
import {
  buttonAttributes,
  blankButton,
  resizeButton,
} from "../../../apps/workbench/src/peripherals/button";
import type { Component } from "../../../apps/workbench/src/shared/types";
import { createRoot } from "./themed-root";

function button(
  x: number,
  id: string,
  key?: string,
  definition = blankButton,
): Component {
  return {
    id,
    name: "Button",
    library: "6",
    location: { x, y: 60 },
    attributes: id === "native" ? {} : buttonAttributes({ ...definition, key }),
  };
}
export const testButtons = [
  button(-40, "a", "KeyA", resizeButton(blankButton, "nw", { x: -30, y: -40 })),
  button(450, "b", "Space"),
  button(600, "c", "KeyZ"),
  button(750, "d", "KeyZ"),
  button(900, "native"),
  // An unsupported definition must not compete for the valid KeyA binding.
  {
    ...button(1050, "unknown"),
    attributes: {
      buttonDefinition: JSON.stringify({
        ...blankButton,
        key: "KeyA",
        pressed: true,
      }),
    },
  },
];

/** Run the real canvas, keyboard shortcuts and simulation queue against
 * the host fixture. The keycap's immediate feedback and the command
 * sequence are distinct outcomes. */
export async function verifyButtonInput(
  workbench: Workbench,
  edges: string[],
  changeRevision: () => void,
) {
  const { stores, actions } = workbench;
  const stop = handleShortcuts(stores, actions);
  const host = document.createElement("div");
  const field = document.createElement("input");
  document.body.append(host, field);
  const root = createRoot(host);
  const show = (active: boolean) =>
    root.render(
      <WorkbenchProvider value={workbench}>
        <CanvasRegion
          active={active}
          placement={{
            tool: null,
            template: null,
            attributes: {},
            loading: false,
            error: "",
            repeat: false,
            setRepeat() {},
            change() {},
            rotate() {},
          }}
        />
      </WorkbenchProvider>,
    );
  const canvas = () => host.querySelector<HTMLElement>(".canvas")!;
  const down = () =>
    [...host.querySelectorAll("[data-keycap][data-down]")].map((e) =>
      e.getAttribute("data-keycap"),
    );
  const key = (
    code: string,
    props: KeyboardEventInit = {},
    target: HTMLElement = canvas(),
  ) =>
    !target.dispatchEvent(
      new KeyboardEvent("keydown", {
        code,
        key: code === "Space" ? " " : code.slice(-1).toLowerCase(),
        bubbles: true,
        cancelable: true,
        ...props,
      }),
    );
  const up = (code: string) =>
    canvas().dispatchEvent(new KeyboardEvent("keyup", { code, bubbles: true }));
  const nextEdges = async () => {
    await act(async () => {
      await actions.simulation.run(currentView(stores), "tick");
    });
    return edges.splice(0);
  };
  try {
    await act(async () => show(true));
    assert.equal(host.querySelector('[data-keycap="unknown"]'), null);
    await act(async () => actions.editor.chooseTool("poke"));
    await act(async () => {
      key("KeyA");
    });
    assert.deepEqual(down(), ["a"]);
    assert.deepEqual(await nextEdges(), ["main a 1"]);
    await act(async () => changeRevision());
    assert.deepEqual(down(), []);
    await act(async () => {
      key("KeyA", { repeat: true });
      up("KeyA");
    });
    assert.deepEqual(await nextEdges(), ["main a 0"]);

    await act(async () => {
      assert(!key("KeyA", { ctrlKey: true }));
      assert(!key("KeyA", { isComposing: true }));
      assert(!key("KeyA", { keyCode: 229 }));
      assert(!key("KeyA", {}, field));
      assert(!key("KeyZ"), "duplicate bindings cannot pick an arbitrary part");
      const modal = document.createElement("dialog");
      modal.open = true;
      document.body.append(modal);
      assert(!key("Space"));
      modal.remove();
      canvas().blur();
      assert(key("Space", {}, document.body));
      assert(key("Space", { repeat: true }, document.body));
      canvas().focus();
      assert(key("KeyA"));
    });
    assert.deepEqual(down(), ["a", "b"]);
    assert.deepEqual(await nextEdges(), ["main b 1", "main a 1"]);
    await act(async () => {
      const [vx, vy, width] = canvas()
        .querySelector("svg[viewBox]")!
        .getAttribute("viewBox")!
        .split(" ")
        .map(Number);
      canvas().dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerId: 7,
          button: 0,
          // Inside the expanded keycap, beyond both old edges and both axes.
          clientX: ((-155 - vx) * 600) / width,
          clientY: ((-5 - vy) * 600) / width,
        }),
      );
      up("KeyA");
    });
    assert.deepEqual(down(), ["a", "b"], "the pointer still holds A");
    assert.deepEqual(await nextEdges(), []);
    await act(async () => {
      canvas().dispatchEvent(
        new PointerEvent("lostpointercapture", { pointerId: 7 }),
      );
    });
    assert.deepEqual(down(), ["b"]);
    await act(async () => field.focus());
    assert.deepEqual(down(), []);
    assert.deepEqual(await nextEdges(), ["main a 0", "main b 0"]);

    await act(async () => {
      actions.editor.select(currentView(stores), ["native"]);
      canvas().focus();
    });
    await act(async () => {
      key("Space");
      up("Space");
      key("Enter");
      up("Enter");
    });
    assert.deepEqual(await nextEdges(), [
      "main native 1",
      "main native 0",
      "main native 1",
      "main native 0",
    ]);
    await act(async () => {
      actions.editor.select(currentView(stores), []);
      key("KeyA");
      actions.editor.chooseTool("select");
    });
    assert.deepEqual(down(), []);
    assert.deepEqual(await nextEdges(), ["main a 1", "main a 0"]);
    await act(async () => actions.editor.chooseTool("poke"));
    await act(async () => {
      key("KeyA");
      show(false);
    });
    assert.deepEqual(down(), []);
    assert(!key("Space"));
    await act(async () => show(true));
    assert.equal(host.querySelector('[data-keycap="unknown"]'), null);
    await act(async () => {
      key("Space");
    });
  } finally {
    await act(async () => root.unmount());
    stop();
    host.remove();
    field.remove();
  }
  assert.deepEqual(await nextEdges(), [
    "main a 1",
    "main a 0",
    "main b 1",
    "main b 0",
  ]);
  console.log(
    "PASS: canvas keys and pointers share one edge per button, preserve native shortcuts and release across focus, revision, tool and pane changes",
  );
}
