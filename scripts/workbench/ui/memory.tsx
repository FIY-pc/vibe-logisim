import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import {
  MemoryPanel,
  type MemoryWrite,
} from "../../../apps/workbench/src/simulation/MemoryPanel";
import type { Document } from "../../../apps/workbench/src/shared/types";
import type { MemoryPage } from "../../../apps/workbench/src/generated/MemoryPage";

export async function verifyMemory(doc: Document) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const calls: MemoryWrite[] = [];
  const reads: number[] = [];
  const page = (offset: number, ram = false): MemoryPage => ({
    componentId: "c10_10",
    offset,
    length: 256,
    addressBits: 8,
    dataBits: 8,
    words: Array(64).fill(0),
    storage: ram ? "runtime" : "design",
  });
  const draw = async (revision: string, data?: MemoryPage) => {
    const ram = !!data;
    await act(async () =>
      root.render(
        <MemoryPanel
          key={ram ? "run" : "design"}
          doc={{ ...doc, revision }}
          circuit="main"
          component={{
            id: "c10_10",
            name: ram ? "RAM" : "ROM",
            library: "4",
            location: { x: 10, y: 10 },
            attributes: {},
          }}
          live={ram}
          page={data ?? null}
          state="时钟暂停"
          ticks={0}
          designSaved={true}
          automatic={true}
          start={async () => true}
          readPage={async (offset) => {
            reads.push(offset);
            return page(offset, ram);
          }}
          writePage={async (write) => {
            calls.push(write);
            return true;
          }}
          onClose={() => {}}
        />,
      ),
    );
  };
  const field = (address: string) =>
    element.querySelector<HTMLInputElement>(`[aria-label="地址 ${address}"]`)!;
  const put = async (address: string, text: string) => {
    const input = field(address);
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set?.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const enter = async (address: string, composing = false) => {
    await act(async () => {
      field(address).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
          isComposing: composing,
        }),
      );
    });
  };
  try {
    await draw("r1");
    await put("05", "0a");
    await enter("05", true);
    assert.equal(calls.length, 0);
    await enter("05");
    assert.deepEqual(calls.pop(), {
      offset: 0,
      address: 5,
      expected: "00",
      value: "0A",
    });
    await act(async () =>
      element
        .querySelector<HTMLButtonElement>('[aria-label="下一页地址"]')!
        .click(),
    );
    await put("45", "100");
    await enter("45");
    assert.match(
      element.querySelector("[role=alert]")!.textContent!,
      /00 到 FF/,
    );
    assert.equal(calls.length, 0);
    await put("45", "5c");
    await enter("45");
    assert.deepEqual(calls.pop(), {
      offset: 64,
      address: 69,
      expected: "00",
      value: "5C",
    });
    await draw("r2");
    assert.deepEqual(reads, [0, 64, 64]);
    assert(field("45"));
    await draw("r2", page(0, true));
    await put("05", "D4");
    const moved = page(0, true);
    moved.words[5] = 37;
    await draw("r2", moved);
    await enter("05");
    assert.equal(calls.length, 0);
    assert.match(element.querySelector("[role=alert]")!.textContent!, /已变化/);
    await put("07", "ff");
    await enter("07");
    assert.deepEqual(calls.pop(), {
      offset: 0,
      address: 7,
      expected: "00",
      value: "FF",
    });
  } finally {
    await act(async () => root.unmount());
    element.remove();
  }
  console.log(
    "PASS: memory writes target the edited address on either page, reject changed words, and reload ROM at the current offset",
  );
}
