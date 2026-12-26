// Run against a real Rust Host and a disposable project. No GUI or model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import {
  applyDocumentChange,
  createClient,
  httpTransport,
  HostError,
  componentState,
  connectionIndex,
  connectedPorts,
  type InputEvent,
  type Sequence,
} from "../index.ts";

const source = `<project source="2.15.0.2.exe" version="1.0">
 <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
 <main name="main"/><circuit name="main">
 <comp lib="0" loc="(40,80)" name="Pin"><a name="label" val="D"/><a name="tristate" val="false"/></comp>
 <comp lib="1" loc="(120,80)" name="NOT Gate"><a name="size" val="20"/></comp>
 <comp lib="0" loc="(180,80)" name="Pin"><a name="label" val="Q"/><a name="facing" val="west"/><a name="output" val="true"/></comp>
 <wire from="(40,80)" to="(100,80)"/><wire from="(120,80)" to="(180,80)"/>
 </circuit></project>`;

test(
  "two clients share an unsaved edit and one live run",
  { timeout: 60_000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "ts-workbench-"));
    const project = join(folder, "new project");
    const path = join(project, "inverter.circ");
    const executable = resolve(
      import.meta.dirname,
      "../../../target/debug/vibe-workbench-host",
    );
    const host = spawn(executable, [], {
      stdio: ["ignore", "ignore", "pipe"],
      env: {
        ...process.env,
        VIBE_WORKBENCH_STATE: join(folder, "state"),
        VIBE_WORKBENCH_PORT: "0",
        VIBE_LOGISIM_NO_UPDATE_CHECK: "1",
      },
    });
    const closed = once(host, "close");
    t.after(async () => {
      if (host.exitCode === null && host.signalCode === null) host.kill();
      await closed;
      await rm(folder, { force: true, recursive: true });
    });
    const stderr = createInterface({ input: host.stderr });
    const [line] = await Promise.race([
      once(stderr, "line"),
      closed.then(() => {
        throw new Error("Host exited before listening");
      }),
    ]);
    const address = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(address, line);
    const client = createClient(httpTransport(address));
    const peer = createClient(httpTransport(address));
    await mkdir(project);
    await writeFile(path, source);
    const workspace = await client.openFolder(project);
    assert.equal(workspace.path, project);
    await client.request({ op: "setAutoSave", mode: "off" });
    const initial = await client.open(path);
    const old = peer.circuit(await peer.read(initial.id), initial.main);
    const pin = initial.circuits[0].components.find(
      (c) => c.attributes.label === "Q",
    )!;
    const input = initial.circuits[0].components.find(
      (c) => c.attributes.label === "D",
    )!;
    const edited = await client
      .circuit(initial, initial.main)
      .edit({ kind: "attributes", id: pin.id, values: { label: "Y" } });
    const current = applyDocumentChange(initial, edited.change);
    assert.ok(current?.dirty);
    assert.equal((await peer.status()).documents[0].revision, current.revision);
    assert.equal(await readFile(path, "utf8"), source);
    await assert.rejects(
      old.edit({ kind: "delete", ids: [pin.id] }),
      (error) => error instanceof HostError && error.code === "STALE_REVISION",
    );
    const undo = await peer.undo(current);
    const reverted = applyDocumentChange(current, undo.change);
    assert.ok(reverted);
    assert.equal(
      reverted.circuits[0].components.find((c) => c.attributes.label === "Q")
        ?.name,
      "Pin",
    );
    const restored = applyDocumentChange(
      reverted,
      (await client.redo(reverted)).change,
    );
    assert.ok(restored);
    const sheet = peer.circuit(restored, restored.main);
    const plan: Sequence = {
      ticks: 1,
      inputs: { D: 0 },
      events: [{ tick: 1, values: { D: 1 } }],
      watches: [{ driver: "Y", expected: [{ tick: 1, value: 0 }] }],
    };
    const check = await sheet.check(JSON.stringify(plan));
    assert.ok(check.kind === "timing" && check.completed);
    assert.equal(check.document, restored.id);
    assert.equal(check.revision, restored.revision);
    assert.equal(check.origin, "desktop");
    assert.equal(check.dirty, true);
    assert.match(check.dependencies, /^[0-9a-f]{64}$/);
    assert.equal(check.passed, 1);
    assert.deepEqual(check.plan, plan);
    const inverter = restored.circuits[0].components.find(
      (c) => c.name === "NOT Gate",
    )!;
    assert.deepEqual(check.targets, [
      { driver: "Y", component: inverter.id, port: 0 },
    ]);
    assert.equal(check.checks[0].driver, "Y");
    assert.equal(check.checks[0].component, inverter.id);
    const vector = await sheet.check(
      JSON.stringify([{ inputs: { D: 1 }, expected: { Y: 0 } }]),
    );
    assert.ok(vector.completed && vector.passed === 1);
    assert.equal(vector.document, check.document);
    assert.equal(vector.dependencies, check.dependencies);
    assert.deepEqual(vector.targets, [
      { pin: "Y", component: pin.id, port: 0 },
    ]);
    await assert.rejects(
      sheet.check(JSON.stringify(plan).replace('"Y"', '"Q"')),
    );
    await assert.rejects(
      old.check(JSON.stringify(plan)),
      (e) => e instanceof HostError && e.code === "STALE_REVISION",
    );
    const { focus } = await sheet.connections({
      components: [input.id],
      wires: [],
    });
    const index = connectionIndex(focus);
    const bits = index.components.get(input.id)!.ends[0].netBits!;
    assert.ok(
      connectedPorts(index, bits).some(
        (p) => p.component.factoryName === "NOT Gate",
      ),
    );
    const experiment = await sheet.simulate(
      [
        { inputs: { D: 0 }, expected: { Y: 1 } },
        { inputs: { D: 1 }, expected: { Y: 0 } },
      ],
      { engine: "auto" },
    );
    assert.equal(experiment.passed, 2);
    assert.equal(experiment.isolated, true);
    assert.equal(experiment.revision, restored.revision);
    assert.match((await sheet.render()).image, /iVBORw0KGgo/);
    const ready = Promise.withResolvers<void>();
    const unsubscribe = peer.subscribe(({ topic }) => {
      if (topic === "resync") ready.resolve();
    });
    try {
      await ready.promise;
      const run = await sheet.start({ engine: "auto" });
      const initialFrame = await peer.readFrame(run);
      assert.equal(initialFrame.components[pin.id].ports[0], "1");
      const receipt = await client.request({
        op: "simulationCommand",
        runId: run.runId,
        command: { kind: "input", componentId: input.id, bits: "1" },
      });
      const frame = await peer.readFrame(run, receipt.commandSequence);
      assert.equal(frame.commandSequence, receipt.commandSequence);
      assert.equal(frame.components[input.id].input, "1");
      assert.equal(initialFrame.components[input.id].input, "0");
      // A private experiment with a different stimulus must leave the
      // running circuit unchanged.
      const trace = await sheet.trace({
        ticks: 2,
        inputs: { D: 0 },
        events: [],
        buttons: [],
        watches: [{ component: pin.id, port: 0, name: "Y" }],
        engine: "auto",
      });
      assert.ok(trace.isolated && trace.completed);
      assert.deepEqual(
        trace.samples.map((sample) => sample.signals.Y.value),
        [1, 1, 1],
      );
      // A fresh client subscribes after the command. The host sends a complete
      // snapshot before deltas, so it must still see the same run and command.
      assert.equal(
        (await client.readFrame(run, receipt.commandSequence)).components[
          pin.id
        ].ports[0],
        "0",
      );
      assert.equal(
        componentState(pin.id, frame.components[pin.id]).ports[0].value,
        0,
      );
      const live = await peer.read(initial.id);
      assert.equal(live.revision, restored.revision);
      assert.ok(live.dirty);
      const next = await peer.drive(run, {
        kind: "input",
        componentId: input.id,
        bits: "0",
      });
      assert.equal(next.components[pin.id].ports[0], "1");
      await client.stop(run);
      await assert.rejects(
        peer.readFrame(run, next.commandSequence + 1, 3000),
        (error) => error instanceof HostError && error.code === "SESSION_ENDED",
      );
    } finally {
      unsubscribe();
    }
    assert.equal(peer.latestFrame(), null);
    const saved = await peer.save(restored);
    assert.ok(!saved.dirty);
    await client.close(saved);
    const reopened = await peer.open(path);
    assert.ok(
      reopened.circuits[0].components.some((c) => c.attributes.label === "Y"),
    );
    const result = await peer
      .circuit(reopened, reopened.main)
      .simulate([{ inputs: { D: 1 }, expected: { Y: 0 } }]);
    assert.equal(result.passed, 1);
    const after = await peer
      .circuit(reopened, reopened.main)
      .check(JSON.stringify(plan));
    assert.ok(after.kind === "timing" && !after.dirty);
    assert.deepEqual(after.targets, check.targets);
    assert.equal(after.dependencies, check.dependencies);
    const { runtime } = await peer.status();
    for (const [version, available] of [
      ["2.15.0.2.exe", runtime.legacyAvailable],
      ["2.16.2.2.jar", runtime.available],
    ] as const) {
      await t.test(
        `batch and ordered events on ${version}`,
        { skip: !available },
        () => checkBatch(peer, version),
      );
    }
  },
);

// Both registers receive the same data. Two inverters delay just the
// second path, so neither possible order of individual events is equivalent.
async function checkBatch(
  client: ReturnType<typeof createClient>,
  version: string,
) {
  const parts = [80, 200].map(
    (y, i) => `
    <comp lib="1" name="Register" loc="(300,${y})"><a name="width" val="1"/></comp>
    <comp lib="0" name="Pin" loc="(380,${y})"><a name="output" val="true"/><a name="facing" val="west"/><a name="label" val="Q${i}"/></comp>
    <wire from="(300,${y})" to="(380,${y})"/>
    <wire from="(210,${y + 20})" to="(280,${y + 20})"/>
    <wire from="(210,150)" to="(210,${y + 20})"/>`,
  );
  const doc = await client.importXml(
    `capture-${version}.circ`,
    `<project source="${version}" version="1.0">
    <lib name="0" desc="#Wiring"/><lib name="1" desc="#Memory"/><lib name="2" desc="#Gates"/>
    <main name="main"/><circuit name="main">
    <comp lib="0" name="Pin" loc="(100,80)"><a name="label" val="D"/><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(100,150)"><a name="label" val="CLK"/><a name="tristate" val="false"/></comp>
    <wire from="(100,150)" to="(210,150)"/>
    <wire from="(100,80)" to="(160,80)"/><wire from="(160,80)" to="(270,80)"/>
    <wire from="(160,80)" to="(160,200)"/><wire from="(160,200)" to="(230,200)"/>
    <comp lib="2" name="NOT Gate" loc="(250,200)"><a name="size" val="20"/></comp>
    <comp lib="2" name="NOT Gate" loc="(270,200)"><a name="size" val="20"/></comp>
    ${parts.join("")}</circuit></project>`,
  );
  const sheet = client.circuit(doc, doc.main);
  const data = { tick: 1, input: "D", value: 1 };
  const clock = { tick: 1, input: "CLK", value: 1 };
  const batch = { tick: 1, values: { D: 1, CLK: 1 } };
  const plan = (events: InputEvent[]): Sequence => ({
    ticks: 1,
    inputs: { D: 0, CLK: 0 },
    events,
    watches: [1, 0].map((value, i) => ({
      driver: "Q" + i,
      expected: [{ tick: 1, value }],
    })),
  });
  for (const [events, bits] of [
    [[batch], "10"],
    [[{ tick: 1, values: { CLK: 1, D: 1 } }], "10"],
    [[data, clock], "11"],
    [[clock, data], "00"],
  ] satisfies [InputEvent[], string][]) {
    const run = await sheet.check(JSON.stringify(plan(events)));
    assert.ok(run.kind === "timing" && run.completed);
    assert.equal(run.engine, "compatibility");
    assert.equal(run.checks.map((r) => r.bits).join(""), bits);
    assert.equal(run.passed, bits === "10" ? 2 : 1);
    const trace = await sheet.trace({
      inputs: { D: 0, CLK: 0 },
      ticks: 1,
      events,
      buttons: [],
      engine: "auto",
      watches: run.targets.map(({ component, port, driver }) => ({
        component,
        port,
        name: driver!,
      })),
    });
    const { Q0, Q1 } = trace.samples[1].signals;
    assert.equal(Q0.bits + Q1.bits, bits);
  }
  await assert.rejects(sheet.check(JSON.stringify(plan([batch, data]))));
  await assert.rejects(
    sheet.check(JSON.stringify(plan([batch])).replace('"D":1', '"D":0,"D":1')),
  );
}
