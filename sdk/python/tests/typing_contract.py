"""Consumer-side checks for the installed SDK, checked statically in CI.

Strict mypy rejects an unused ignore, so each negative case must keep producing
the stated error. assert_type also rejects an accidental fallback to Any.
"""

from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Literal

from typing_extensions import assert_type
from vibelogisim import (
    Bit,
    BitReading,
    Capture,
    Circuit,
    CircuitTest,
    Client,
    Component,
    Desktop,
    Draft,
    Failure,
    Port,
    Probe,
    Project,
    Record,
    Sample,
    ScreenPlacement,
    SDKError,
    Sequence,
    Simulation,
    Source,
    Transition,
    Vectors,
    Vram,
    WaitTimeout,
    Wire,
)
from vibelogisim.components import build_jar
from vibelogisim.fragment import Connection
from vibelogisim.peripherals import Button, Display, Mouse
from vibelogisim.sequence import Change as TimingChange
from vibelogisim.sequence import Check, Step
from vibelogisim.vectors import Change as VectorChange


def edit_and_save(path: Path) -> None:
    with Project.new() as project, project.edit() as draft:
        assert_type(project, Project)
        assert_type(draft, Draft)
        sheet = assert_type(draft.main, Circuit)
        source = assert_type(sheet.input("A", (60, 80)), Port)
        output = sheet.output("Y", (320, 80))
        gate = assert_type(sheet.place("NOT Gate", (200, 80), library="#Gates"), Component)
        with sheet.route() as route:
            route.connect(source, gate.inputs[0])
            route.connect(gate.out, output, first="horizontal")
        assert_type(sheet.find("Pin", label="Y").one()[0].source, Port)
        assert_type(gate[0][0].contacts[0], Bit)
        assert_type(output.drivers[0].port, Port)
        assert_type(sheet.wires[0], Wire)
        for conflict in sheet.width_errors:
            assert_type(conflict["points"][0]["width"], int)
        assert_type(sheet.fragment(gate).net(gate[0][0]), Connection)
        for start, end in sheet.snapshot().diff(sheet).added_wires:
            assert_type(start, tuple[int, int])
            assert_type(end, tuple[int, int])
        project.apply(draft)
        project.save(path)
        assert_type(project.export(path.with_suffix(".zip"))["entry"], str)
    with Project.inspect(path) as drawing:
        assert_type(drawing.main.pin("Y").attributes, Mapping[str, str])
    with Project.open(path) as reopened, reopened.simulate() as run:
        assert_type(run, Simulation)
        sample = assert_type(run.set(A=1), Sample)
        assert_type(sample.read("Y"), int)
        assert_type(sample.bit("Y", 0), BitReading)
        assert_type(sample.source, Source | None)
        if sample.source:
            assert_type(sample.source.observe["Y"], Probe)
        with sample.fork(reopened, limit=0) as branch:
            assert_type(branch.set({"A": 0}).bits("Y"), str)
        saved = Capture([sample])
        assert_type(Capture.from_json(saved.to_json()).samples[0], Sample)
        assert_type(sample.failure("Y", 1), Failure)


def check_wiring(project: Project, draft: Draft) -> None:
    report = project.check()
    assert_type(report.ok, bool)
    assert_type(report.circuits, tuple[str, ...])
    assert_type(report.to_dict(), dict[str, object])
    for issue in draft.check(circuit=draft.main.name).diagnostics:
        assert_type(issue.severity, Literal["error", "warning"])
        assert_type(issue.location, tuple[int, int] | None)
        assert_type(issue.bits, tuple[int, ...])


def draw_cell(draft: Draft) -> None:
    cell = draft.add_circuit("Cell")
    with cell.draw() as batch:
        batch.input("D", (60, 80))
        batch.output("Q", (180, 80))
        batch.connect((60, 80), (180, 80))
    positions = {"D": (100, 140), "Q": (220, 140)}
    shapes = [{"tag": "rect", "x": 100, "y": 100, "width": 120, "height": 80}]
    cell.set_symbol(positions, shapes=shapes, anchor=(100, 140))
    cell.set_symbol({cell.pin("D"): positions["D"], "Q": positions["Q"]}, shapes=shapes, anchor=(100, 140))
    instance = draft.main.place(cell, (180, 80))
    assert_type(instance["Q"], Port)
    assert_type(instance.inside, Circuit)
    assert_type(instance.specialize("Copy").definition, Circuit)


def library(source: Path) -> None:
    assert_type(build_jar(source, "example.Library", "components.jar"), Path)


def peripherals(draft: Draft) -> None:
    devices = draft.main.peripherals
    devices.mouse((120, 100))
    devices.button((180, 180), label="Write")
    clock = draft.main.place("Clock", (180, 240), library="#Wiring")
    position: ScreenPlacement = {"x": 20, "y": -5, "extent": 100}
    display = assert_type(devices.pixel_screen((420, 80), bits=4, screen=position), Display)
    assert_type(display.vram, Vram | None)
    assert_type(devices.displays.one().signals["Data"], Port)
    button = assert_type(devices.buttons.one(), Button)
    mouse = assert_type(devices.mice.one(), Mouse)
    mouse.attach(display)
    with display.edit() as drawing:
        drawing["screen"] = position
    draft.main.connect(clock.out, display.signals["Clk"])
    draft.main.connect(button.out, display.signals["WE"])
    with draft.simulate(drives={"X": mouse.x}, observe={"CLK": clock.out}) as run:
        assert_type(run.vram(display), tuple[int, ...])
        run.watch(lambda event: assert_type(event.after, Sample))
        run.respond(lambda event: {"X": event.after.ticks}, drives="X")
        assert_type(run.next_event(limit=10, ready=lambda event: event.rising("CLK")), Transition)
        try:
            assert_type(run.next_edge("CLK", edge="falling", limit=10).before, Sample)
        except WaitTimeout:
            assert_type(run.sample, Sample)
        except SDKError as error:
            assert_type(error.code, str)
            raise


def reference(steps: Iterator[Step]) -> Iterator[dict[str, int]]:
    for step in steps:
        yield {"Q": step.inputs["D"]}


def compare(sheet: Circuit) -> None:
    expected = {(sheet.pin("Q").id, 0): {0: 0}}
    Sequence.from_steps(inputs={"D": 0}, steps=[()], expected=expected)
    Sequence.from_rows([({"D": 1}, {("driver", "Q"): 1})])
    plan = Sequence.from_rows([{"D": 0}, ({"D": 1}, {"Q": 1})], observe=["Q"])
    case = plan.with_initial(D=1).append({"D": 0}).with_reference(reference)
    record = assert_type(case.run(sheet, actions=True), Record)
    assert_type(record.trace("Q"), tuple[int | None, ...])
    assert_type(record.trace("Q", bits=True), tuple[str, ...])
    for action in record.actions():
        assert_type(action.after["Q"], int)
    report = record.check(case)
    assert_type(report.by_step()[0].check("Q"), Check)
    for change in report.compare(case.check(sheet)).fixed:
        assert_type(change, TimingChange)
    vectors = Vectors([{"inputs": {"D": 0}, "expected": {"Q": 0}}])
    measured = vectors.check(sheet)
    for result in measured.compare(vectors.check(sheet)).fixed:
        assert_type(result, VectorChange)
    if measured.failed:
        assert_type(CircuitTest.from_failure(measured).cases, Vectors | Sequence)


def desktop(executable: Path, invitation: str) -> None:
    with (
        Client() as client,
        client.attach(window=client.windows()[0]["window"]) as attached,
        attached.edit() as draft,
    ):
        assert_type(attached.outline(json=False), str)
        assert_type(attached.outline()["main"], str)
        frame = attached.sample()
        if frame["available"] is True:
            assert_type(frame["clock"]["ticks"], int)
        assert_type(attached.apply(draft)["saved"], bool)
    with Desktop.connect(executable, invitation) as desk, desk.snapshot() as snapshot:
        page = desk.inspect()
        for item in page.all_items():
            if item["kind"] == "component":
                assert_type(item["part"], str)
        with page.preview_input(
            snapshot.main.pin("Y")[0], snapshot.main.signal("A"), reason="Replace driver"
        ) as trial:
            assert_type(trial.main, Circuit)
            assert_type(trial.propose()["id"], str)


def rejected(project: Project, draft: Draft, run: Simulation, port: Port) -> None:
    draft.save("file.circ")  # type: ignore[attr-defined]
    Project.inspect("file.circ").check()  # type: ignore[attr-defined]
    project.check(circuit=project.main)  # type: ignore[arg-type]
    project.apply(project)  # type: ignore[arg-type]
    draft.main.input("A", (50, 60), width="4")  # type: ignore[arg-type]
    draft.main.connect(port, (160, 80))  # type: ignore[call-overload]
    draft.main.connect(port, port, (100, 80))  # type: ignore[call-overload]
    draft.main.pin("Y").update(width=4)  # type: ignore[arg-type]
    draft.main.set_symbol({1: (20, 20)}, shapes=[])  # type: ignore[dict-item]
    draft.main.peripherals.text_screen((60, 80), bits=4)  # type: ignore[arg-type]
    run.set(A="1")  # type: ignore[arg-type]
    run.next_edge("CLK", edge="up", limit=3)  # type: ignore[arg-type]
    run.tick().set(A=1)  # type: ignore[attr-defined]
