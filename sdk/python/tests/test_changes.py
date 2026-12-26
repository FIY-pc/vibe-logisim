"""Physical, electrical and definition preservation are independent checks."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError
from vibelogisim._coverage import coverage, difference


EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "inverter.circ"


class Changes(unittest.TestCase):
    def test_coverage_ignores_reversal_and_subdivision(self):
        a = coverage([((-10**8, -20), (10**8, -20)), ((3, 60), (3, -20))])
        b = coverage([((0, -20), (-10**8, -20)), ((10**8, -20), (40, -20)),
                      ((3, 60), (3, 30)), ((3, -20), (3, 30))])
        self.assertEqual(list(difference(a, b)), [((0, -20), (40, -20))])
        self.assertFalse(list(difference(b, a)))

    def test_records_can_reorder_but_layers_cannot(self):
        layers = '<appear><rect/><ellipse/></appear>'
        part = '<comp loc="(0,0)"><a name="x" val="1"/><a name="y" val="2"/></comp>'
        other = '<comp loc="(0,0)"><a name="y" val="2"/><a name="x" val="1"/></comp>'
        wire = '<wire from="(0,0)" to="(10,0)"/>'
        reverse = '<wire from="(10,0)" to="(0,0)"/>'

        def signature(content):
            with TemporaryDirectory() as folder:
                file = Path(folder) / "pair.circ"
                file.write_text('<project><main name="test"/><circuit name="test">' +
                                content + '</circuit></project>', encoding="utf-8")
                with Project.open(file) as project:
                    return project._request("definitionHashes")["test"]

        old = signature(layers + part + wire)
        self.assertEqual(old, signature(reverse + other + layers))
        self.assertNotEqual(old, signature(layers + part + wire.replace("10", "20")))
        self.assertNotEqual(old, signature(layers + part.replace('val="1"', 'val="0"') + wire))
        self.assertNotEqual(old, signature(layers.replace("<rect/><ellipse/>", "<ellipse/><rect/>") + part + wire))

    def test_pin_placement_keeps_the_configured_terminal(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            with c.draw() as group:
                group.output("Y", (120, 60), facing="south", labelloc="north")
            y = c.pin("Y")[0]
            self.assertEqual(y.component.attributes["labelloc"], "north")
            a = c.input("A", (120, 160), facing="north", labelloc="south")
            c.connect(a, y)
            self.assertEqual(a.component.attributes["facing"], "north")
            self.assertEqual(y.source, a)
            rev = draft.revision
            with self.assertRaises(SDKError):
                c.input("B", (160, 160), facing="up")
            self.assertEqual(rev, draft.revision)

    def test_insert_after_tee(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            a = c.input("A", (60, 100))
            y = c.output("Y", (340, 100))
            c.connect(a, y)
            original = c.snapshot()
            tap = c.output("Tap", (340, 20))
            c.connect(a, tap, tap=(120, 100), via=[(120, 20)])
            before = c.snapshot()
            original.diff(before).assert_preserved()
            self.assertEqual(before.branch(y), (((340, 100), (120, 100)),))
            self.assertEqual(before.branch(tap), (((340, 20), (120, 20)), ((120, 20), (120, 100))))
            gate = c.insert_before(y, "NOT Gate", (240, 100), library="#Gates",
                                   entry=1, output=0, size="20")
            change = before.diff(c)
            self.assertEqual(change.added[0].kind, "NOT Gate")
            self.assertEqual(change.removed_wires, (((220, 100), (240, 100)),))
            self.assertEqual(len(change.splits), 1)
            self.assertEqual(len(change.driver_changes), 1)
            self.assertEqual(change.driver_changes[0].receiver, (y.component.id, y.index))
            self.assertEqual(gate[1].source, a)
            self.assertEqual(y.source, gate.out)
            self.assertEqual(tap.source, a)
            change.assert_preserved(rewire=y)
            for options in ({}, {"reroute": y}, {"rewire": tap}, {"rewire": a}):
                with self.assertRaises(SDKError):
                    change.assert_preserved(**options)

    def test_same_coverage_different_connection(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "cross.circ"
            cross = EXAMPLE.read_text().replace("</circuit>", """
                <comp lib="0" loc="(240,40)" name="Pin"><a name="label" val="B"/></comp>
                <wire from="(240,40)" to="(240,160)"/></circuit>""")
            path.write_text(cross)
            with Project.open(path) as p:
                before = p.main.snapshot()
            path.write_text(cross.replace('from="(240,40)" to="(240,160)"',
                            'from="(240,40)" to="(240,100)"/><wire from="(240,100)" to="(240,160)"')
                            .replace('from="(200,100)" to="(280,100)"',
                            'from="(200,100)" to="(240,100)"/><wire from="(240,100)" to="(280,100)"'))
            with Project.open(path) as p:
                change = before.diff(p.main)
            self.assertFalse(change.removed_wires)
            self.assertFalse(change.added_wires)
            self.assertTrue(change.driver_changes)
            self.assertTrue(change.joins)
            with self.assertRaises(SDKError):
                change.assert_preserved()

    def test_detour_sibling_and_cli(self):
        with TemporaryDirectory() as folder:
            path = Path(folder) / "changed.circ"
            with Project.open(EXAMPLE) as p:
                y = p.main.pin("Y")[0]
                old = p.main.snapshot(other_definitions=True)
            detour = EXAMPLE.read_text().replace(
                '<wire from="(200,100)" to="(280,100)"/>',
                '<wire from="(200,100)" to="(200,130)"/><wire from="(200,130)" to="(280,130)"/>'
                '<wire from="(280,130)" to="(280,100)"/>')
            path.write_text(detour)
            with Project.open(path) as other:
                d = old.diff(other.main)
                self.assertFalse(d.driver_changes)
                with self.assertRaises(SDKError):
                    d.assert_preserved()
                d.assert_preserved(reroute=y)
                with self.assertRaises(SDKError):
                    old.branch(other.main.pin("Y")[0])
            path.write_text(detour.replace("</project>", '<circuit name="Another"/></project>'))
            with Project.open(path) as other:
                d = old.diff(other.main)
                self.assertEqual(d.other_definitions, ("Another",))
                with self.assertRaises(SDKError):
                    d.assert_preserved(reroute=y)
            run = subprocess.run([sys.executable, "-m", "vibelogisim", "diff", str(EXAMPLE), str(path),
                                  "--json"], capture_output=True, text=True, check=True)
            data = json.loads(run.stdout)
            self.assertEqual(data["other_definitions"], ["Another"])
            self.assertEqual(data["removed_wires"], [[[200, 100], [280, 100]]])
