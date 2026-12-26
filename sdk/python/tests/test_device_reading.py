"""Independent simulations own the devices, including nested occurrences."""
from pathlib import Path
from tempfile import TemporaryDirectory
import runpy
import unittest

from vibelogisim import Failure, Project, SDKError


ENGINES = ("rust", "compatibility")


class DeviceReadingTests(unittest.TestCase):
    def project(self, body):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        path = Path(temp.name) / "board.circ"
        path.write_text(body, encoding="utf-8")
        return Project.open(path)

    def test_ram_example_checks_the_stored_word(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "ram.py"
        api = runpy.run_path(str(example))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "ram.circ"
            api["make"](path)
            api["check"](path)
            with Project.open(path) as p, p.edit() as draft:
                draft.circuit("Cell").one("Constant", at=(140, 120)).update(value="0x5a")
                p.apply(draft)
                p.save()
            with self.assertRaises(AssertionError):
                api["check"](path)

    def test_memory_is_stable_and_bounded(self):
        with self.project("""<project source="2.15.0.2" version="1.0">
        <lib name="w" desc="#Wiring"/><lib name="m" desc="#Memory"/>
        <main name="main"/><circuit name="main">
        <comp lib="m" name="RAM" loc="(300,100)">
        <a name="addrWidth" val="4"/><a name="dataWidth" val="8"/>
        <a name="bus" val="separate"/><a name="Select" val="high"/></comp>
        <comp lib="w" name="Clock" loc="(230,140)"/>
        <comp lib="w" name="Pin" loc="(160,100)"><a name="label" val="addr"/><a name="width" val="4"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(160,120)"><a name="label" val="data"/><a name="width" val="8"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(210,140)"><a name="label" val="sel"/><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(250,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(270,140)"><a name="tristate" val="false"/></comp>
        <comp lib="w" name="Pin" loc="(190,140)"><a name="label" val="enable"/><a name="tristate" val="false"/></comp>
        </circuit></project>""") as p:
            ram = p.main.one("RAM")
            for engine in ENGINES:
                with p.simulate(engine=engine) as s:
                    self.assertEqual(s.memory(ram, 2, 3), (0, 0, 0))
                    s.set(addr=3, data=165, sel=1, enable=1)
                    sample = s.tick()
                    self.assertEqual(s.memory(ram, 2, 3), (0, 165, 0))
                    for at, count in [(0, 0), (0, 129), (15, 2), (0xffffffff, 2)]:
                        with self.assertRaises(SDKError):
                            s.memory(ram, at, count)
                    self.assertEqual(s.memory(ram, 3), (165,))
                    self.assertIs(s.sample, sample)
                    with self.assertRaises(SDKError) as err:
                        s.registers(ram)
                    self.assertEqual(err.exception.code, "UNSUPPORTED_DEVICE")
                    s.reset()
                    self.assertEqual(s.memory(ram, 3), (0,))
            self.assertFalse(p.dirty)

    def test_instances_drive_and_replay_independently(self):
        with self.project("""<project source="2.15.0.2" version="1.0">
    <lib name="0" desc="#Wiring"/><lib name="5" desc="#I/O"/>
    <main name="main"/><circuit name="main">
    <comp name="cell" loc="(200,100)"/><comp name="cell" loc="(200,160)"/>
    </circuit><circuit name="cell"><comp lib="5" name="Button" loc="(100,100)"/></circuit>
    </project>""") as p:
            a, b = [i.inside.one("Button") for i in p.main.find("cell")]
            drives = dict(a=a, b=b)
            for engine in ENGINES:
                with p.simulate(engine=engine, drives=drives, observe=drives) as s:
                    sample = s.set(a=1, b=0)
                    self.assertEqual(sample.signals, dict(a="1", b="0"))
                    with self.assertRaises(SDKError):
                        s.set(a=0, b=2)
                    self.assertEqual(s.sample.signals, sample.signals)
                    switched = s.set(a=0, b=1)
                    self.assertEqual(switched.signals, dict(a="0", b="1"))
                    failure = Failure.from_json(switched.failure("b", 0).to_json())
                    self.assertEqual(failure.replay(p, limit=0).read("b"), 1)

    def test_nonpersistent_column_matrix(self):
        with self.project("""<project source="2.15.0.2" version="1.0">
    <lib name="0" desc="#Wiring"/><lib name="5" desc="#I/O"/>
    <main name="main"/><circuit name="main">
    <comp lib="5" name="DotMatrix" loc="(200,40)">
        <a name="matrixcols" val="2"/><a name="matrixrows" val="3"/>
        <a name="inputtype" val="column"/><a name="persist" val="0"/></comp>
    <comp lib="0" name="Pin" loc="(200,100)">
        <a name="width" val="3"/><a name="label" val="A"/><a name="tristate" val="false"/></comp>
    <comp lib="0" name="Pin" loc="(210,100)">
        <a name="width" val="3"/><a name="label" val="B"/><a name="tristate" val="false"/></comp>
    <wire from="(200,100)" to="(200,40)"/>
    <wire from="(210,100)" to="(210,40)"/>
    </circuit></project>""") as p:
            matrix = p.main.one("DotMatrix")
            for engine in ENGINES:
                with p.simulate(engine=engine) as s:
                    s.set(A=6, B=1)
                    self.assertEqual(s.matrix(matrix), ("10", "10", "01"))

    def test_commit_and_current_wires_are_different(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            d = c.input("D", (100, 100), width=8)
            sync = c.input("Sync", (100, 120))
            screen = c.peripherals.display((400, 100), inputs={"D": 8, "Sync": 1, "Spare": 1},
                                           update={"onChange": "Sync"})
            c.connect(d, screen.signals["D"])
            c.connect(sync, screen.signals["Sync"])
            c.peripherals.display((400, 460), inputs={"T": 1}, update={"onChange": "T"})
            p.apply(draft)
            screen, blank = p.main.peripherals.displays
            for engine in ENGINES:
                with p.simulate(observe=screen.signals, engine=engine) as s:
                    self.assertIsNone(s.received(blank))
                    for accepted in (23, 91):
                        s.reset()
                        s.set(D=accepted, Sync=1)
                        sample = s.set(D=52)
                        self.assertEqual(sample.read("D"), 52)
                        self.assertEqual(s.received(screen),
                                         dict(D=f"{accepted:08b}", Sync="1", Spare=None))
                        self.assertIs(s.sample, sample)
                        self.assertEqual(s.ticks, 0)
