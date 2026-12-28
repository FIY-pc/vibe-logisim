import assert from "node:assert/strict";
import { act } from "react";
import { createRoot } from "./themed-root";
import { InterfaceEditor } from "../../../apps/workbench/src/editor/InterfaceEditor";
import { TraceCheck } from "../../../apps/workbench/src/simulation/TraceCheck";
import { VectorCheck } from "../../../apps/workbench/src/simulation/VectorCheck";
import {
  SimulationMenu,
  SimulationTransport,
} from "../../../apps/workbench/src/simulation/SimulationControls";
import type { SimulationStatus } from "../../../apps/workbench/src/simulation/store";
import {
  SpeedControl,
  SpeedPanel,
} from "../../../apps/workbench/src/simulation/SpeedControl";
import { FeedbackDialog } from "../../../apps/workbench/src/shell/Feedback";
import { openMenu, clickMenuItem } from "./workbench";

export async function verifyDialogControls() {
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  const globals = globalThis as any;
  const previous = globals.__command;
  const oldBBox = (SVGElement.prototype as any).getBBox;
  // jsdom has no SVG layout; only field/action state is tested here.
  (SVGElement.prototype as any).getBBox = () => ({
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  });
  const input = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const button = (text: string) =>
    [...document.querySelectorAll("button")].find(
      (b) => b.textContent === text,
    )!;
  const type = async (field: HTMLInputElement, value: string) => {
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const calls: any[] = [];
  globals.__command = async (request: any) => {
    calls.push(request);
    if (request.op === "interfaceRead")
      return {
        ports: [
          {
            id: "port",
            label: "IN",
            direction: "input",
            width: 1,
            x: 10,
            y: 20,
            internalX: 10,
            internalY: 20,
            disconnect: false,
          },
        ],
        shapes: [],
        uses: [],
        newPinLocation: { x: 20, y: 20 },
      };
    if (request.op === "interfacePreview")
      return {
        previewId: "preview",
        impacts: [],
        addedPorts: 0,
        removedPorts: 0,
        changed: true,
      };
    if (request.op === "diagnostics") return { version: "fixture", issues: [] };
    throw Error(`Unexpected request ${request.op}`);
  };
  try {
    await act(async () =>
      root.render(
        <InterfaceEditor
          doc={{ id: "doc", revision: "r1" } as any}
          circuit="main"
          onClose={() => {}}
          onDocument={() => {}}
        />,
      ),
    );
    const width = input("IN 位宽");
    await type(width, "invalid");
    await act(async () => width.blur());
    assert.equal(width.value, "1", "invalid numeric drafts reset on blur");
    await type(width, "8");
    await act(async () =>
      width.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    const name = input("IN 名称");
    await type(name, "DATA");
    await act(async () => name.blur());
    assert.equal(calls.length, 1, "field commits only update the local draft");
    await act(async () => button("预览修改").click());
    assert.equal(calls.at(-1).draft.ports[0].width, 8);
    assert.equal(calls.at(-1).draft.ports[0].label, "DATA");
    assert.equal(button("应用").type, "button");

    const active: SimulationStatus = {
      current: true,
      live: true,
      exists: true,
      running: true,
      automatic: true,
      circuit: "main",
      ticks: 42,
      stale: false,
      frequency: 2,
      engine: "rust",
    };
    let speedOpened = false;
    let engine = "compatibility";
    let preparing = false;
    await act(async () =>
      root.render(
        <SimulationMenu
          contextKey="doc:main"
          circuitName="main"
          status={active}
          disabled={false}
          shortcuts={{}}
          run={() => {}}
          onSpeed={() => {
            speedOpened = true;
          }}
          engineChoice="compatibility"
          prepareStart={() => {
            preparing = true;
            return () => {
              preparing = false;
            };
          }}
          onApply={(selected) => {
            engine = selected;
          }}
          capture={async () => {}}
          onObservations={() => {}}
          onError={() => {}}
        />,
      ),
    );
    await openMenu("仿真");
    assert(preparing);
    await clickMenuItem("时钟调速…");
    assert(speedOpened);
    assert(!preparing);
    await openMenu("仿真");
    await clickMenuItem("仿真引擎…");
    assert(!preparing);
    const auto = document.querySelector<HTMLButtonElement>(
      '.simulation-settings [role="radio"]',
    )!;
    const settings = document.querySelector(".simulation-settings")!;
    assert.match(settings.textContent!, /本次仿真使用高速引擎/);
    assert.match(settings.textContent!, /自动改用原版/);
    assert.match(auto.textContent ?? "", /高速/);
    assert.equal(auto.getAttribute("aria-checked"), "false");
    await act(async () => auto.click());
    assert.equal(engine, "compatibility");
    await act(async () => button("应用").click());
    assert.equal(engine, "auto");
    assert(!document.querySelector(".simulation-settings"));

    const transport = (status: SimulationStatus) =>
      act(async () =>
        root.render(
          <SimulationTransport
            status={status}
            disabled={false}
            shortcuts={{}}
            run={() => {}}
            speed={null}
          />,
        ),
      );
    await transport(active);
    const engineStatus = () =>
      document.querySelector(".runtime-transport .run-engine")!;
    assert.equal(engineStatus().textContent, "高速");
    assert.equal(
      engineStatus().getAttribute("aria-label"),
      "本次仿真使用高速引擎",
    );
    assert(!engineStatus().querySelector("button"));
    const original = { ...active, engine: "compatibility" as const };
    await transport(original);
    assert.equal(engineStatus().textContent, "原版");
    assert.equal(
      engineStatus().getAttribute("aria-label"),
      "本次仿真使用原版引擎",
    );
    assert(!engineStatus().querySelector("button"));
    const fallbackReason = "电路「计数器」中的元件「U1」暂不支持。";
    await transport({ ...original, fallbackReason });
    await act(async () => engineStatus().querySelector("button")!.click());
    assert.equal(
      document.querySelector(".engine-reason p")?.textContent,
      fallbackReason,
    );
    await transport(active);
    assert(!document.querySelector(".engine-reason"));

    // Verify unified speed control: inline cap editing, slider keyboard stepping
    // into/out of MAX, and fractional live formatting.
    let speed = { limit: 179.95, full: false };
    const renderSpeed = async (
      next = speed,
      actual: number | undefined = undefined,
      running = false,
    ) => {
      await act(async () =>
        root.render(
          <SpeedPanel
            disabled={false}
            active
            running={running}
            speed={next}
            actual={actual}
            change={async (limit, full) => {
              speed = { limit, full };
              return true;
            }}
          />,
        ),
      );
    };
    await renderSpeed(speed, undefined, false);
    const slider = document.querySelector<HTMLDivElement>('[role="slider"]')!;
    await act(async () => {
      slider.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    assert.deepEqual(speed, { limit: 128, full: false });
    await renderSpeed({ limit: 65536, full: false });
    await act(async () => {
      document
        .querySelector<HTMLDivElement>('[role="slider"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
    });
    assert.deepEqual(speed, { limit: 65536, full: true });
    await renderSpeed(speed, 16939.63, true);
    await act(async () => {
      document.querySelector<HTMLButtonElement>(".speed-restore")!.click();
    });
    assert.deepEqual(speed, { limit: 65536, full: false });
    await renderSpeed(speed);
    const capInput = input("时钟上限");
    await type(capInput, "65536.5");
    await act(async () => capInput.blur());
    assert.deepEqual(speed, { limit: 65536.5, full: false });

    await act(async () =>
      root.render(
        <SpeedControl
          open={false}
          onOpenChange={() => {}}
          disabled={false}
          active
          running
          speed={{ limit: 132.8, full: false }}
          actual={132.76}
          change={async () => true}
        />,
      ),
    );
    assert.equal(document.querySelector(".speed-live")?.textContent, "132.76");

    await act(async () => root.render(<FeedbackDialog onClose={() => {}} />));
    const diagnostic = document.querySelector<HTMLTextAreaElement>(
      '[aria-label="诊断预览"]',
    )!;
    assert(diagnostic.readOnly);
    assert.match(diagnostic.value, /fixture/);
    assert(diagnostic.closest(".rt-TextAreaRoot"));
    assert(
      button("前往反馈页").disabled,
      "feedback submission still requires saving the diagnostic first",
    );
    const checks: any[] = [];
    let finish!: (value: unknown) => void;
    globals.__command = async (request: any) => {
      checks.push(request);
      if (request.op === "connections")
        return {
          focus: {
            components: ["DATA", "Q"].map((label, i) => ({
              componentId: label,
              selector: { label },
              ends: [{ width: 32, direction: i === 0 ? "output" : "input" }],
            })),
          },
        };
      assert.equal(request.op, "simulate");
      if (request.engine === "auto")
        return new Promise((resolve) => {
          finish = resolve;
        });
      return {
        engine: "compatibility",
        runtime: { runtimeVersion: "2.16" },
        rows: request.vectors.map(({ inputs }: any) => ({
          inputs,
          outputs: { Q: { bits: "x" } },
        })),
      };
    };
    await act(async () =>
      root.render(
        <VectorCheck
          doc={
            {
              id: "id",
              revision: "new",
              circuits: [{ name: "main", components: [] }],
              libraries: [{ id: "0", descriptor: "#Wiring" }],
            } as any
          }
          circuit={
            {
              name: "main",
              components: ["DATA", "Q"].map((id) => ({
                id,
                attributes: { label: id },
                name: "Pin",
                library: "0",
              })),
            } as any
          }
          onClose={() => {}}
        />,
      ),
    );
    assert.deepEqual(
      checks.map((c) => c.op),
      ["connections", "simulate"],
    );
    assert.equal(checks[1].revision, "new");
    assert.deepEqual(checks[1].vectors, [
      { inputs: { DATA: 0 }, expected: {} },
    ]);
    const radios = document.querySelectorAll<HTMLButtonElement>(
      '.vector-check [role="radio"]',
    );
    assert.match(radios[0].textContent ?? "", /自动/);
    await act(async () => radios[1].click());
    await act(async () => finish({ engine: "rust", rows: [] }));
    assert.match(
      document.querySelector(".vector-check [role=status]")!.textContent!,
      /原版 2.16/,
    );
    const data = input("DATA");
    await type(data, "?".repeat(32));
    assert.equal(button("计算").disabled, true);
    await type(data, "1".repeat(31) + "?");
    assert.equal(checks.length, 3, "edits stay local until submit");
    await act(async () => button("计算").click());
    assert.deepEqual(
      checks.at(-1).vectors.map((v: any) => v.inputs.DATA),
      [4294967294, 4294967295],
    );
    assert.equal(document.querySelectorAll(".vector-check tbody tr").length, 2);
    const placing: string[] = [];
    await act(async () =>
      root.render(
        <VectorCheck
          key="new"
          doc={{ id: "id", revision: "blank", circuits: [] } as any}
          circuit={{ name: "main", components: [], wires: [] }}
          onPlaceInput={() => placing.push("input")}
          onPlaceOutput={() => placing.push("output")}
          onClose={() => {}}
        />,
      ),
    );
    assert.equal(document.querySelector("[role=alert]"), null);
    await act(async () => button("放置输入引脚").click());
    assert.deepEqual(placing, ["input"]);

    let comparisons = 0;
    const aliases = { left: "A", right: "B", out: "Y" };
    const ids = ["right", "out", "left"];
    const unnamed: any[] = [];
    globals.__command = async (request: any) => {
      unnamed.push(request);
      if (request.op === "connections")
        return {
          focus: {
            components: ids.map((componentId) => ({
              componentId,
              ends: [
                {
                  width: 1,
                  direction: componentId === "out" ? "input" : "output",
                },
              ],
            })),
          },
        };
      assert.deepEqual(request.pin_names, aliases);
      if (request.op === "render") return { image: "data:," };
      assert.equal(request.op, "simulate");
      return {
        engine: "rust",
        rows: request.vectors.map(({ inputs }: any) => ({
          inputs,
          outputs: { Y: { bits: "x" } },
        })),
      };
    };
    await act(async () =>
      root.render(
        <VectorCheck
          key="unnamed"
          onCompare={() => comparisons++}
          doc={
            {
              id: "id",
              revision: "fresh",
              circuits: [{ name: "main", components: [] }],
              libraries: [{ id: "0", descriptor: "#Wiring" }],
            } as any
          }
          circuit={{
            name: "main",
            wires: [],
            components: ids.map((id) => ({
              id,
              name: "Pin",
              library: "0",
              attributes: { output: String(id === "out") },
              location: {
                x: id === "left" ? 40 : 100,
                y: id === "out" ? 100 : 40,
              },
            })),
          }}
          onClose={() => {}}
        />,
      ),
    );
    assert.deepEqual(
      unnamed.map((r) => r.op),
      ["connections", "simulate"],
    );
    assert.equal(document.querySelectorAll(".vector-check tbody tr").length, 4);
    assert.match(
      document.querySelector(".vector-check thead")!.textContent!,
      /实际输出/,
    );
    assert.equal(
      document.querySelector<HTMLDetailsElement>(".vector-options")!.open,
      false,
    );
    await act(async () => button("核对预期输出…").click());
    assert.equal(comparisons, 1);
    assert.match(
      document.querySelector(".vector-check")!.textContent!,
      /输出引脚是否已接线/,
    );
    await act(async () =>
      document
        .querySelectorAll<HTMLButtonElement>('.vector-check [role="tab"]')[2]
        .focus(),
    );
    assert(
      document.querySelector('.vector-check img[alt="带临时引脚名的电路"]'),
    );
    assert.deepEqual(
      unnamed.map((r) => r.op),
      ["connections", "simulate", "render"],
    );
    const cases: any[] = [];
    globals.__command = async (request: any) => {
      cases.push(request);
      assert.equal(request.op, "checkCases");
      assert.equal(request.circuit, "main");
      assert.equal(request.revision, "fresh");
      if (cases.length === 3)
        return { document: request.id, revision: "obsolete", circuit: "main" };
      if (cases.length === 2)
        return {
          document: request.id,
          revision: "fresh",
          circuit: "main",
          kind: "timing",
          plan: {
            inputs: { D: 0, CLK: 0 },
            events: [{ tick: 4, values: { D: 1, CLK: 1 } }],
          },
          completed: true,
          throughTick: 4,
          oscillating: false,
          passed: 1,
          checks: [
            {
              component: "out",
              port: 0,
              tick: 2,
              expected: 1,
              bits: "1",
              value: 1,
              status: "passed",
            },
            {
              driver: "Q",
              component: "out",
              port: 0,
              tick: 4,
              expected: 1,
              bits: "0",
              value: 0,
              status: "failed",
            },
          ],
        };
      return {
        document: request.id,
        revision: "fresh",
        circuit: "main",
        kind: "vectors",
        passed: 1,
        rows: [
          {
            inputs: { A: 1 },
            expected: { Y: 1 },
            outputs: { Y: { bits: "1", value: 1 } },
            status: "passed",
            oscillating: false,
          },
        ],
      };
    };
    await act(async () =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '.vector-check [role="tab"]',
        ),
      ]
        .find((tab) => tab.textContent?.includes("核对用例"))!
        .focus(),
    );
    async function paste(contents: string) {
      const e = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(e, "clipboardData", {
        value: { getData: () => contents },
      });
      await act(async () => {
        input("粘贴用例").dispatchEvent(e);
      });
      assert(e.defaultPrevented);
    }
    await paste('[{"inputs":{"A":1},"expected":{"Y":1}}]');
    assert.equal(cases[0].input, '[{"inputs":{"A":1},"expected":{"Y":1}}]');
    assert(
      document.querySelector(".case-summary")?.textContent?.includes("1/1"),
    );
    await paste('{"ticks":4}');
    assert(
      document.querySelector(".case-summary")?.textContent?.includes("1/2"),
    );
    assert.equal(
      document.querySelector('.case-rows tr[data-state="failed"] td')
        ?.textContent,
      "4",
    );
    assert.equal(document.querySelectorAll(".case-rows tbody tr").length, 2);
    assert.match(
      document.querySelector(".case-events")!.textContent!,
      /同时设置 D=1，CLK=1/,
    );
    assert.match(
      document.querySelector(".case-rows")!.textContent!,
      /Q 的驱动端/,
    );
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    let copy = "";
    try {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            copy = text;
          },
        },
      });
      await act(async () => button("复制首个反例").click());
      assert.deepEqual(JSON.parse(copy).cases, {
        inputs: { D: 0, CLK: 0 },
        ticks: 4,
        events: [{ tick: 4, values: { D: 1, CLK: 1 } }],
        watches: [{ driver: "Q", expected: [{ tick: 4, value: 1 }] }],
      });
    } finally {
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    await act(async () =>
      document
        .querySelector<HTMLElement>(".case-filter [role=checkbox]")!
        .click(),
    );
    assert.equal(document.querySelectorAll(".case-rows tbody tr").length, 1);
    assert.equal(document.querySelector(".case-rows td")!.textContent, "4");
    await act(async () => button("重新核对").click());
    assert.equal(cases[2].input, cases[1].input);
    assert(!document.querySelector(".case-summary"));
    assert(
      document
        .querySelector(".vector-check [role=alert]")
        ?.textContent?.includes("已改变"),
    );
    const traces: any[] = [];
    globals.__command = async (request: any) => {
      traces.push(request);
      assert.equal(request.op, "trace");
      return {
        engine: "rust",
        completed: true,
        samples: Array.from({ length: request.ticks + 1 }, (_, tick) => ({
          tick,
          oscillating: false,
          signals: {
            Q: {
              bits:
                tick === 100 ? "1110 1EE0" : tick ? "1010 0101" : "0000 0000",
            },
          },
        })),
      };
    };
    await act(async () =>
      root.render(
        <TraceCheck
          target={{ id: "test", revision: "rev", circuit: "top" }}
          inputs={[
            { id: "c", name: "CLK", width: 1 },
            { id: "d", name: "D", width: 8 },
          ]}
          outputs={[{ id: "q", name: "Q", width: 8 }]}
        />,
      ),
    );
    await act(async () => button("添加时钟周期").click());
    await type(input("第 1 步 D"), "100");
    assert(button("查看波形").disabled);
    await type(input("第 1 步 D"), "A5");
    await type(input("第 2 步 D"), "A5");
    await type(input("结束 tick"), "100");
    await act(async () => button("查看波形").click());
    assert.equal(traces.length, 1);
    assert.equal(traces[0].engine, "auto");
    assert.deepEqual(traces[0].inputs, { CLK: 0, D: 0 });
    assert.deepEqual(traces[0].events, [
      { input: "D", value: 165, tick: 1 },
      { input: "CLK", value: 1, tick: 1 },
      { input: "CLK", value: 0, tick: 2 },
    ]);
    assert.deepEqual(traces[0].watches, [
      { component: "q", name: "Q", port: 0 },
    ]);
    assert.equal(
      document.querySelector(".waveform-label code")?.textContent,
      "A5",
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="下一段波形"]')!
        .click(),
    );
    assert.match(
      document.querySelector(".waveform-caption")!.textContent!,
      /100 tick/,
    );
    // The high nibble is hex E. Only the low nibble has a conflict.
    const signal = document.querySelector(".waveform-label code")!;
    assert.equal(signal.textContent, "E!");
    assert.equal(signal.getAttribute("aria-label"), "电气错误 · 1110 1EE0");
    assert.equal(signal.getAttribute("tabindex"), "0");
    assert.equal(document.querySelectorAll(".waveform-label small").length, 2);
    assert(document.querySelector(".waveform-row .trace-error"));
    await act(async () => button("编辑输入").click());
    assert.equal(input("第 1 步 D").value, "A5");
    assert.equal(input("结束 tick").value, "100");
    assert.equal(traces.length, 1);
    console.log(
      "PASS: an input sequence applies data before its selected clock, validates bus width and retains the draft across waveform pages",
    );
    console.log(
      "PASS: Themes dialog controls retain numeric validation, local field commits, explicit preview/submit and read-only diagnostics",
    );
  } finally {
    await act(async () => root.unmount());
    node.remove();
    globals.__command = previous;
    (SVGElement.prototype as any).getBBox = oldBBox;
  }
}
