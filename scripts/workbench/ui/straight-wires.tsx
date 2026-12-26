import assert from "node:assert/strict";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { createWorkbench } from "../../../apps/workbench/src/app/createWorkbench";
import { currentView } from "../../../apps/workbench/src/app/view";
import type { PlaceDrawing } from "../../../apps/workbench/src/editor/usePlacementQueue";
import { Canvas } from "../../../apps/workbench/src/editor/Canvas";
import { straightWireGroups } from "../../../apps/workbench/src/editor/geometry";
import {
  buildScene,
  clipLiveWires,
} from "../../../apps/workbench/src/editor/paint";
import type {
  Circuit,
  Document,
  Edit,
  Tool,
} from "../../../apps/workbench/src/shared/types";

const line = (id: string, x1: number, y1: number, x2: number, y2: number) => ({
  id,
  from: { x: x1, y: y1 },
  to: { x: x2, y: y2 },
});
const main = (wires: Circuit["wires"]): Circuit => ({
  name: "main",
  components: [],
  wires,
});
const picture = (wires: Circuit["wires"]) =>
  buildScene(main(wires), () => null, new Set());
const straight = [
  line("w0", 0, 100, 100, 100),
  line("w1", 200, 100, 100, 100), // Reversed file order/direction is valid.
  line("w2", 200, 100, 300, 100),
];
const expectGroup = (
  groups: Map<string, string[]>,
  id: string,
  wanted: string[],
) => assert.deepEqual([...groups.get(id)!].sort(), [...wanted].sort());

export async function verifyStraightWires() {
  let groups = straightWireGroups(picture(straight));
  for (const wire of straight) expectGroup(groups, wire.id, ["w0", "w1", "w2"]);
  groups = straightWireGroups(
    picture(
      straight.map((w) => ({
        ...w,
        from: { x: w.from.y, y: w.from.x },
        to: { x: w.to.y, y: w.to.x },
      })),
    ),
  );
  expectGroup(groups, "w1", ["w0", "w1", "w2"]);

  // Bends must remain individually selectable, even within one wire gesture.
  const bend = line("bend", 300, 100, 300, 200);
  groups = straightWireGroups(picture([...straight, bend]));
  expectGroup(groups, "w2", ["w0", "w1", "w2"]);
  expectGroup(groups, "bend", ["bend"]);

  // A branch at an otherwise invisible break stops selection on both sides.
  groups = straightWireGroups(
    picture([...straight, line("branch", 100, 100, 100, 200)]),
  );
  expectGroup(groups, "w0", ["w0"]);
  expectGroup(groups, "w1", ["w1", "w2"]);
  expectGroup(groups, "branch", ["branch"]);
  // WireRepair merges two collinear ends before splitting at junctions.
  // An intact crossing stays independent even at a break in the other run.
  const through = line("through", 100, 50, 100, 150);
  const across = [...straight, through];
  for (const wires of [
    across,
    across.map((w) => line(w.id, w.to.y, w.to.x, w.from.y, w.from.x)),
  ]) {
    const scene = picture(wires);
    assert.deepEqual(scene.dots, []);
    groups = straightWireGroups(scene);
    expectGroup(groups, "w0", ["w0", "w1", "w2"]);
    expectGroup(groups, "through", ["through"]);
  }
  const plain = picture([line("run", 0, 100, 300, 100), through]);
  assert.deepEqual(plain.dots, []);
  const leg = line("leg", 100, 100, 100, 150);
  const junction = [{ x: 100, y: 100, error: false }];
  assert.deepEqual(picture([plain.wires[0], leg]).dots, junction);
  const tee = picture([plain.wires[0], leg]);
  assert.deepEqual([...tee.wireStarts].sort(), ["0,100", "100,150", "300,100"]);
  assert(!plain.wireStarts.has("100,100"));
  assert(!picture([...straight, bend]).wireStarts.has("300,100"));
  const joined = picture([...straight, line("top", 100, 50, 100, 100), leg]);
  assert.deepEqual(joined.dots, junction);
  groups = straightWireGroups(joined);
  expectGroup(groups, "w0", ["w0"]);
  expectGroup(groups, "w1", ["w1", "w2"]);
  expectGroup(groups, "top", ["top"]);
  expectGroup(groups, "leg", ["leg"]);
  // A component port at the crossing also prevents the initial merge.
  const withPort = main(across);
  withPort.components.push({
    id: "at-crossing",
    library: "0",
    name: "Tunnel",
    attributes: {},
    location: { x: 100, y: 100 },
  });
  const box = { x: -10, y: -10, width: 10, height: 20 };
  const scene = buildScene(
    withPort,
    () => ({
      picture: {
        bounds: box,
        ink: box,
        ports: [{ index: 0, x: 0, y: 0, width: 1, direction: "input" }],
        ops: [],
      },
      definition: null,
      error: "",
    }),
    new Set(),
  );
  assert.deepEqual(scene.dots, junction);
  groups = straightWireGroups(scene);
  expectGroup(groups, "w0", ["w0"]);
  expectGroup(groups, "w1", ["w1", "w2"]);

  // Hide selected spans even when the live runtime merged them. Preserve
  // the color of both remainders, parallel wires, and a crossing wire.
  const painted: [number, number, number, number, string][] = [];
  const draw = clipLiveWires(
    [...straight, line("v", 0, 80, 0, 20)],
    (...args) => painted.push(args),
  );
  draw(300, 100, 0, 100, "hidden");
  draw(0, 100, 80, 100, "hidden");
  draw(330, 100, -10, 100, "a");
  draw(0, 0, 0, 100, "b");
  draw(0, 90, 300, 90, "c");
  draw(100, 50, 100, 150, "d");
  assert.deepEqual(painted, [
    [-10, 100, 0, 100, "a"],
    [300, 100, 330, 100, "a"],
    [0, 0, 0, 20, "b"],
    [0, 80, 0, 100, "b"],
    [0, 90, 300, 90, "c"],
    [100, 50, 100, 150, "d"],
  ]);

  // Exercise real pointer selection, perpendicular dragging and deletion.
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const oldCommand = (globalThis as any).__command;
  (globalThis as any).__command = async (request: any) => {
    if (request.op === "movePreview")
      return { removed: [], added: [], unconnected: [] };
    return { focus: { components: [], wires: [], wireBundles: [] } };
  };
  const circuit = main([...across, bend]);
  const doc: Document = {
    id: "straight-wires",
    name: "straight.circ",
    revision: "r1",
    paletteIdentity: "straight-wires",
    libraries: [],
    main: "main",
    path: null,
    dirty: false,
    canUndo: false,
    canRedo: false,
    circuits: [circuit],
  };
  const edits: Edit[] = [];
  const errors: unknown[] = [];
  let selected: string[] = [];
  let submitDrawing: PlaceDrawing | null = null;
  let shown = doc;
  let busy = false;
  const onBusy = (value: boolean) => {
    busy = value;
  };
  function Harness({ tool = "select" }: { tool?: Tool }) {
    const [selection, setSelection] = useState<string[]>([]);
    selected = selection;
    return (
      <Canvas
        onBusy={onBusy}
        doc={shown}
        circuit={shown.circuits[0]}
        tool={tool}
        selection={selection}
        setSelection={setSelection}
        place={null}
        placement={{
          tool: null,
          template: null,
          attributes: {},
          loading: false,
          error: "",
          repeat: true,
          setRepeat: () => {},
          change: () => {},
          rotate: () => {},
        }}
        onPlace={
          submitDrawing ??
          (async (_revision, edit) => {
            edits.push(edit);
            return { revision: "r1" };
          })
        }
        onCancelPlace={() => {}}
        edit={async (edit) => {
          edits.push(edit);
        }}
        live={null}
        pending={[]}
        pressed={null}
        onPoke={() => {}}
        onPress={() => {}}
        onRelease={() => {}}
        onError={(e) => errors.push(e)}
        fitToken={0}
        onOpenMemory={() => {}}
        onEnterCircuit={() => {}}
      />
    );
  }
  const pointer = async (
    type: string,
    x: number,
    y: number,
    shiftKey = false,
  ) => {
    const [vx, vy, vw] = container
      .querySelector("svg[viewBox]")!
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    const scale = 600 / vw;
    await act(async () => {
      container.querySelector(".canvas")!.dispatchEvent(
        new MouseEvent(type, {
          bubbles: true,
          button: 0,
          clientX: (x - vx) * scale,
          clientY: (y - vy) * scale,
          shiftKey,
        }),
      );
    });
  };
  try {
    await act(async () => root.render(<Harness />));
    for (const x of [50, 150, 250]) {
      await pointer("pointerdown", x, 100);
      await pointer("pointerup", x, 100);
      assert.deepEqual([...selected].sort(), ["w0", "w1", "w2"]);
      assert.equal(container.querySelectorAll(".selection-outline").length, 1);
    }
    await pointer("pointerdown", 50, 100);
    await pointer("pointermove", 70, 120);
    assert.equal(busy, true);
    await pointer("pointerup", 70, 120);
    assert.equal(busy, false);
    assert.equal(edits.length, 1);
    const move = edits[0];
    assert.equal(move.kind, "move");
    if (move.kind !== "move") throw new Error("Expected a move");
    assert.deepEqual([...move.ids].sort(), ["w0", "w1", "w2"]);
    assert.deepEqual(move.delta, { x: 0, y: 20 });
    await act(async () => {
      container
        .querySelector(".canvas")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        );
    });
    const deletion = edits[1];
    assert.equal(deletion.kind, "delete");
    if (deletion.kind !== "delete") throw new Error("Expected a deletion");
    assert.deepEqual([...deletion.ids].sort(), ["w0", "w1", "w2"]);
    await pointer("pointerdown", 300, 150);
    await pointer("pointerup", 300, 150);
    assert.deepEqual(selected, ["bend"]);
    await pointer("pointerdown", 150, 100, true);
    await pointer("pointerup", 150, 100, true);
    assert.deepEqual([...selected].sort(), ["bend", "w0", "w1", "w2"]);
    assert.equal(container.querySelectorAll(".selection-outline").length, 2);
    edits.length = 0;
    // Multi-selection can move as a unit even from a loose endpoint.
    await pointer("pointerdown", 0, 100);
    await pointer("pointerup", 20, 140);
    assert.deepEqual(
      edits.map((e) => e.kind),
      ["move"],
    );
    await pointer("pointerdown", 150, 100);
    await pointer("pointerup", 150, 100);
    await act(async () => root.render(<Harness key="loose" />));
    await pointer("pointerdown", 0, 100);
    await pointer("pointerup", 0, 100);
    assert.deepEqual([...selected].sort(), ["w0", "w1", "w2"]);
    await pointer("pointerdown", 0, 100);
    await pointer("pointerup", 0, 160);
    assert.deepEqual(edits[1], {
      kind: "wire",
      points: [
        { x: 0, y: 100 },
        { x: 0, y: 160 },
      ],
    });
    await pointer("pointerdown", 0, 100, true);
    await pointer("pointerup", 0, 160, true);
    assert.equal(edits[2].kind, "move");
    await pointer("pointerdown", 300, 100);
    await pointer("pointerup", 300, 150);
    assert.equal(edits[3].kind, "move");
    // Start a drag while an earlier segment is still a preview. Only the
    // exact acknowledgement may preserve it across the revision change.
    const gates: {
      accept: (revision: string) => void;
      reject: (error: Error) => void;
    }[] = [];
    const sent: string[] = [];
    submitDrawing = (base, edit, accept) =>
      new Promise((resolve, reject) => {
        assert.equal(edit.kind, "wire");
        sent.push(base);
        gates.push({
          accept: (revision) => {
            accept(revision);
            shown = { ...doc, revision };
            root.render(<Harness key="queue" />);
            resolve({ revision });
          },
          reject,
        });
      });
    await act(async () => root.render(<Harness key="queue" />));
    await pointer("pointerdown", 0, 100);
    await pointer("pointerup", 0, 180);
    await pointer("pointerdown", 0, 180);
    await act(async () => gates[0].accept("r2"));
    await pointer("pointerup", 60, 180);
    await pointer("pointerdown", 60, 180);
    await pointer("pointerup", 60, 230);
    await pointer("pointerdown", 60, 230);
    assert.deepEqual(sent, ["r1", "r2"]);
    await act(async () => gates[1].reject(new Error("Changed")));
    assert.match(String(errors.pop()), /Changed.*后续 1 次连线未提交/);
    await pointer("pointerup", 90, 230);
    assert.deepEqual(sent, ["r1", "r2"]);
    await pointer("pointerdown", 0, 100);
    shown = { ...doc, revision: "elsewhere" };
    await act(async () => root.render(<Harness key="queue" />));
    await pointer("pointerup", 0, 230);
    assert.deepEqual(sent, ["r1", "r2"]);
    submitDrawing = null;
    shown = doc;
    // The reported gesture: click, move, click, move, double-click. It must
    // submit one path; the document's straight-waypoint tests check that this
    // exact path becomes one wire, while the bent variant stays two wires.
    for (const [x, y] of [
      [200, 100],
      [100, 200],
    ]) {
      edits.length = 0;
      await act(async () =>
        root.render(<Harness key={`${x},${y}`} tool="wire" />),
      );
      await pointer("pointerdown", 0, 100);
      await pointer("pointerup", 0, 100);
      await pointer("pointermove", 100, 100);
      await pointer("pointerdown", 100, 100);
      await pointer("pointerup", 100, 100);
      await pointer("pointermove", x, y);
      await pointer("pointerdown", x, y);
      await pointer("pointerup", x, y);
      await pointer("pointerdown", x, y);
      await pointer("pointerup", x, y);
      await pointer("dblclick", x, y);
      assert.deepEqual(edits, [
        {
          kind: "wire",
          points: [
            { x: 0, y: 100 },
            { x: 100, y: 100 },
            { x, y },
          ],
        },
      ]);
    }
    assert.deepEqual(errors, []);
    // The preview may never be seen during a fast drag. Only an actual
    // missing route in the resulting view should leave an undo notice.
    for (const scenario of ["blocked", "routed", "away"]) {
      const { stores, actions } = createWorkbench();
      stores.documents.setState({ docs: [doc], active: doc.id });
      (globalThis as any).__command = async () => {
        if (scenario === "away") stores.documents.getState().setActive(null);
        return {
          change: { ...doc, revision: "r2", base: "r1", order: ["main"] },
          revision: "r2",
          selection: { wires: ["w0"], components: [] },
          unconnected: scenario === "routed" ? [] : [{ x: 100, y: 100 }],
        };
      };
      await actions.editor.edit(currentView(stores), {
        kind: "move",
        ids: ["w0"],
        delta: { x: 0, y: 20 },
      });
      const { notice, noticeScope } = stores.notices.getState();
      if (scenario === "blocked") {
        assert.match(notice, /100, 100.*未能接回.*撤销移动/);
        assert.equal(noticeScope, currentView(stores).scope);
      } else assert.equal(notice, "");
    }
  } finally {
    await act(async () => root.unmount());
    container.remove();
    (globalThis as any).__command = oldCommand;
  }
  console.log(
    "PASS: straight wires select, move and delete across invisible breaks; bends, branches and ports remain boundaries",
  );
}
