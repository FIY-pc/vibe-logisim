"""Standalone SDK operations and independent observations by the two readers."""
import os
from pathlib import Path
import runpy
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET
from unittest.mock import patch

from compatibility_readers import readers
from vibelogisim import Project, SDKError


class BuiltinElectrical(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root / "logic.circ"
        (self.root / "product.json").write_text('{"schema":1,"standalone":true}', encoding="utf-8")

    def standalone(self):
        return patch.dict(os.environ, VIBE_WORKBENCH_RESOURCES=str(self.root),
                          VIBE_SDK_CACHE=str(self.root / "cache"), PATH=str(self.root),
                          JAVA_HOME=str(self.root))

    def blank(self, version):
        path = self.root / (version + ".circ")
        with self.standalone(), Project.new() as p:
            p.save(path)
        source = path.read_text(encoding="utf-8")
        self.assertIn('source="2.7.1"', source)
        path.write_text(source.replace("2.7.1", version), encoding="utf-8")
        return path

    @staticmethod
    def gate(c):
        gate = c.place("AND Gate", (180, 100), library="#Gates", inputs="2")
        for label, port in zip("AB", gate.inputs):
            c.connect(c.input(label, (50, port.location[1])), port)
        c.connect(gate.out, c.output("Y", (260, 100)))
        return gate

    def and_table(self, simulation):
        for a in (0, 1):
            for b in (0, 1):
                self.assertEqual(simulation.set(A=a, B=b).read("Y"), a & b)

    def test_standalone_connected_move(self):
        with self.standalone(), Project.new() as p, p.edit() as draft:
            gate = self.gate(draft.main)
            moved = gate.move((20, 0))
            self.assertEqual(moved.location, (200, 100))
            with draft.simulate() as sim:
                self.and_table(sim)

    def test_blank_to_checked_gate_and_back_without_executables(self):
        with self.standalone():
            with Project.new() as p, p.edit() as draft:
                c = draft.main
                c.connect((40, 230), (150, 230))
                gate = self.gate(c)
                self.assertEqual([port.location for port in gate.inputs], [(130, 80), (130, 120)])
                part = c.fragment(gate)
                with part.simulate(drives=dict(zip("AB", gate.inputs)), observe={"Y": gate.out}) as s:
                    self.assertEqual(s.engine, "rust")
                    self.and_table(s)
                p.apply(draft)
                p.save(self.path)
            with Project.open(self.path) as p, p.simulate() as s:
                self.assertEqual(s.engine, "rust")
                self.and_table(s)
                with self.assertRaises(SDKError):
                    p.simulate(engine="compatibility")

    def test_missing_original_reader_identifies_version_and_does_not_break_builtin(self):
        resources = self.root / "vibelogisim"
        resources.mkdir()
        example = Path(__file__).resolve().parents[1] / "examples/inverter.circ"
        xml = example.read_text(encoding="utf-8")
        with patch.dict(os.environ, PATH=str(resources), VIBE_WORKBENCH_RESOURCES=str(resources)):
            for variable in ("VIBE_LOGISIM_JAR", "VIBE_LOGISIM_LEGACY_JAR"):
                os.environ.pop(variable, None)
            for version, variable in (("2.16.2.2.jar", "VIBE_LOGISIM_JAR"),
                                      ("2.15.0.2.exe", "VIBE_LOGISIM_LEGACY_JAR")):
                self.path.write_text(xml.replace("2.16.2.2.jar", version), encoding="utf-8")
                with self.subTest(version=version), Project.open(self.path) as p:
                    with self.assertRaisesRegex(SDKError, rf"{version[:4]}.*{variable}.*JDK.*PATH") as caught:
                        p.simulate(engine="compatibility")
                    self.assertEqual(caught.exception.code, "SIMULATION")
                    self.assertIn("requires the original", str(caught.exception))
                    self.assertNotRegex(str(caught.exception), r"[\u4e00-\u9fff]")
                    with p.simulate() as run:
                        self.assertEqual(run.engine, "rust")
                        self.assertEqual([run.set(A=a).read("Y") for a in (0, 1)], [1, 0])

    def test_local_rewire_on_an_unfinished_sheet_does_not_enable_simulation(self):
        with self.standalone(), Project.new() as p, p.edit() as draft:
            c = draft.main
            a = c.input("A", (80, 80))
            b = c.input("B", (80, 160))
            y = c.output("Y", (280, 80))
            q = c.output("Q", (280, 160))
            wide = c.input("Wide", (80, 240), width=4)
            bad = c.output("Bad", (280, 240))
            c.connect(a, y)
            c.wire(wide.location, bad.location)
            before = c.width_errors
            self.assertEqual(len(before), 1)
            self.assertEqual(sorted(t["width"] for t in before[0]["points"]), [1, 4])
            with self.assertRaises(SDKError) as unresolved:
                _ = bad.net_ids
            self.assertEqual(unresolved.exception.code, "UNRESOLVED")
            rev = draft.revision
            with self.assertRaises(SDKError) as rejected:
                with c.route() as r:
                    r.replace_input(y, b)
                    r.replace_input(bad, a)
            self.assertEqual(rejected.exception.code, "REWIRE")
            self.assertEqual(draft.revision, rev)
            with c.route() as r:
                r.replace_input(y, b)
                r.connect(a, q)
            self.assertTrue(c.same_net(y, b) and c.same_net(a, q))
            self.assertEqual(c.width_errors, before)
            with self.assertRaises(SDKError):
                draft.simulate(engine="rust")
            p.apply(draft)
            p.save(self.path)
        with Project.open(self.path) as p, p.simulate(engine="compatibility") as run:
            self.assertEqual(len(p.main.width_errors), 1)
            for a, b in ((0, 1), (1, 0)):
                sample = run.set(A=a, B=b)
                self.assertEqual((sample.read("Y"), sample.read("Q")), (b, a))

    def test_peripherals_example_uses_generated_carrier_only(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "peripherals.py"
        with self.standalone():
            api = runpy.run_path(str(example))
            api["make"](self.path)
            api["check"](self.path)
            held = self.root / "on-change.circ"
            api["make"](held, on_change=True)
            api["check"](held, on_change=True)
            # The wiring is identical. Only the display can distinguish the two files.
            with self.assertRaises(AssertionError):
                api["check"](held)
            with self.assertRaises(AssertionError):
                api["check"](self.path, on_change=True)
            xml = self.path.read_text(encoding="utf-8")
            self.assertIn("<circ-port ", xml)
            self.path.write_text(xml.replace("<circ-port ", "<other ", 1), encoding="utf-8")
            with Project.open(self.path) as p:
                with self.assertRaises(SDKError):
                    _ = p.main.peripherals.displays.one().signals

    def test_unsupported_placement_and_changed_parent_pin_fail_atomically(self):
        with self.standalone(), Project.new() as p, p.edit() as draft:
            cell = draft.add_circuit("Link")
            cell.connect(cell.input("D", (40, 90)), cell.output("Y", (220, 90)))
            parent = draft.main
            north = parent.place(cell, (200, 140), facing="north")
            parent.place(cell, (300, 140), facing="west")
            parent.connect(parent.input("A", (200, 290)), north["D"])
            parent.connect(north["Y"], parent.output("B", (200, 40)))
            before = draft.revision
            with self.assertRaises(SDKError) as failed:
                cell.pin("D").update(width="4")
            self.assertEqual(failed.exception.code, "INTERFACE")
            with self.assertRaises(SDKError):
                parent.place("Unknown", (300, 280), library="#Wiring")
            self.assertEqual(draft.revision, before)
            north.specialize("Independent")
            with draft.simulate() as s:
                self.assertEqual([s.set(A=x).read("B") for x in (1, 0)], [1, 0])

    def test_custom_appearance_cannot_be_bound_as_default_symbol(self):
        path = self.blank("2.7.1")
        with self.standalone(), Project.open(path) as p, p.edit() as draft:
            cell = draft.add_circuit("Link")
            cell.connect(cell.input("A", (40, 80)), cell.output("Y", (260, 80)))
            draft.main.place(cell, (150, 100))
            p.apply(draft)
            p.save()
        xml = path.read_text(encoding="utf-8")
        xml = xml.replace('<circuit name="Link">', """<circuit name="Link"><appear>
            <rect x="50" y="50" width="200" height="120"/>
            <circ-port x="46" y="56" width="8" height="8" pin="40,80"/>
            <circ-port x="245" y="155" width="10" height="10" pin="260,80"/>
            <circ-anchor x="247" y="157" width="6" height="6" facing="east"/>
            </appear>""")
        path.write_text(xml, encoding="utf-8")
        with self.standalone(), Project.open(path) as p, p.edit() as draft:
            with self.assertRaises(SDKError):
                _ = p.main.one("Link").ports
            before = draft.revision
            with self.assertRaises(SDKError) as failed:
                draft.circuit("Link").pin("A").update(width="8")
            self.assertEqual(failed.exception.code, "INTERFACE")
            self.assertEqual(draft.revision, before)

    def test_unknown_reader_and_reachable_external_library(self):
        dep = self.root / "library.circ"
        with self.standalone(), Project.new() as p:
            p.save(dep)
        source = dep.read_text(encoding="utf-8")
        library = source.replace("<main ", '<lib desc="file#library.circ" name="87"/><main ')
        self.assertNotEqual(library, source)
        # An unused library does not participate in simulation. Structural
        # editing still requires complete bindings for the document.
        self.path.write_text(library, encoding="utf-8")
        with self.standalone(), Project.open(self.path, trust_libraries=True) as p:
            with p.simulate(engine="rust") as sim:
                self.assertEqual(sim.engine, "rust")
            with p.edit() as draft, self.assertRaises(SDKError):
                draft.main.input("A", (60, 80))

        project = ET.fromstring(library)
        ET.SubElement(project.find("circuit"), "comp", lib="87", name=project.find("main").get("name"),
                      loc="(100,100)")
        for xml in (source.replace("2.7.1", "9.1.0"), ET.tostring(project, encoding="unicode")):
            self.path.write_text(xml, encoding="utf-8")
            with self.standalone(), Project.open(self.path, trust_libraries=True) as p:
                with self.assertRaises(SDKError):
                    p.simulate(engine="rust")
                with p.edit() as draft, self.assertRaises(SDKError):
                    draft.main.input("A", (60, 80))

    @staticmethod
    def terminals(c):
        return {(part.id, port.index): (port.location, port.direction, port.width, port.net_ids)
                for part in c.components for port in part.ports}

    def compare_instances(self, project, engine):
        with project.circuit("Both").simulate(engine=engine) as s:
            self.and_table(s)
        with project.simulate(engine=engine) as s:
            for x in (0, 1):
                for y in (0, 1):
                    s.set(**{f"{pin}{i}": v for pin, v in (("A", x), ("B", y)) for i in range(4)})
                    self.assertEqual([s.read(f"Y{i}") for i in range(4)], [x & y] * 4)

    def test_both_compatibility_readers_agree_on_ports_and_values(self):
        for version in readers("2.7.1", "2.15.0.2", "2.16.1"):
            with self.subTest(version=version):
                path = self.blank(version)
                with self.standalone(), Project.open(path) as p, p.edit() as draft:
                    cell = draft.add_circuit("Both")
                    self.gate(cell)
                    top = draft.main
                    offsets = {"east": (60, 0), "north": (0, -60), "west": (-60, 0), "south": (0, 60)}
                    for i, (direction, (dx, dy)) in enumerate(offsets.items()):
                        unit = top.place(cell, (150 + 250 * i, 200), facing=direction)
                        for i_pin, label in enumerate("AB", 1):
                            x, y = unit[label].location
                            at = x - i_pin * dx, y - i_pin * dy
                            top.connect(top.input(f"{label}{i}", at), unit[label])
                        x, y = unit["Y"].location
                        top.connect(unit["Y"], top.output(f"Y{i}", (x + dx, y + dy)))
                    p.apply(draft)
                    p.save()
                with self.standalone(), Project.open(path) as p:
                    ports = self.terminals(p.main)
                    self.compare_instances(p, "auto")
                with Project.open(path) as p:
                    self.assertEqual(ports, self.terminals(p.main))
                    self.compare_instances(p, "compatibility")

    def test_file_version_controls_xor_defaults_and_clock_duration(self):
        for version, expected in (("2.7.1", 0), ("2.15.0.2", 1), ("2.16.1", 0)):
            with self.subTest(version=version), self.standalone():
                path = self.blank(version)
                with Project.open(path) as p, p.edit() as draft:
                    c = draft.main
                    gate = c.place("XOR Gate", (220, 160), library="#Gates", inputs="3")
                    for label, port in zip("ABC", gate.inputs):
                        c.connect(c.input(label, (50, port.location[1])), port)
                    c.connect(gate.out, c.output("Y", (300, 160)))
                    clk = c.place("Clock", (200, 300), library="#Wiring",
                                  highDuration="3", lowDuration="2")
                    c.connect(clk.out, c.output("T", (300, 300)))
                    with draft.simulate() as s:
                        self.assertEqual(s.set(A=1, B=1, C=1).read("Y"), expected)
                        self.assertEqual([s.tick().read("T") for _ in range(7)], [0, 1, 1, 1, 0, 0, 1])
