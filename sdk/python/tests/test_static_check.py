"""End-to-end static diagnostics on real document revisions without a JVM."""
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import Project, SDKError
from vibelogisim._transport import executable


EXAMPLES = Path(__file__).resolve().parents[1] / "examples"


class StaticCheck(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.path = self.home / "电路 检查.circ"
        (self.home / "product.json").write_text('{"schema":1,"standalone":true}', encoding="utf-8")
        self.standalone = dict(VIBE_SDK_BIN=str(executable()), VIBE_SDK_APP="", VIBE_LOGISIM_JAR="",
                               VIBE_WORKBENCH_RESOURCES=str(self.home), VIBE_SDK_CACHE=str(self.home / "cache"),
                               PATH=str(self.home), JAVA_HOME=str(self.home))

    def write(self, body, *, other="", options="", extra=""):
        self.path.write_text(f"""<project source="2.16.2.2" version="1.0">
            <lib desc="#Wiring" name="w"/><lib desc="#Gates" name="g"/>
            <lib desc="#Memory" name="m"/>{extra}<main name="main"/>
            <options>{options}</options><circuit name="main">{body}</circuit>
            {other}</project>""", encoding="utf-8")
        return self.path

    def check(self, body, **kwargs):
        with patch.dict(os.environ, self.standalone), Project.open(self.write(body, **kwargs)) as doc:
            return doc.check()

    def call(self, *args, code=0):
        result = subprocess.run([sys.executable, "-B", "-m", "vibelogisim", *args, "--json"],
                                env={**os.environ, **self.standalone, "PYTHONIOENCODING": "cp1252"}, text=True, encoding="utf-8",
                                capture_output=True, timeout=20)
        self.assertEqual(result.returncode, code, (result.stdout, result.stderr))
        self.assertEqual(result.stderr, "")
        data = json.loads(result.stdout)
        self.assertIs(data["ok"], code == 0)
        return data

    def test_four_independent_errors_together_and_untouched_source(self):
        before = self.write("""
            <comp name="Lost" loc="(500,70)"/>
            <comp lib="g" name="NOT Gate" loc="(200,100)"/>
            <comp lib="w" name="Pin" loc="(50,200)"><a name="width" val="4"/></comp>
            <comp lib="w" name="Pin" loc="(200,200)"><a name="output" val="true"/></comp>
            <wire from="(50,200)" to="(200,200)"/>
            <comp lib="w" name="Pin" loc="(50,300)"/>
            <comp lib="w" name="Pin" loc="(200,300)"/>
            <wire from="(50,300)" to="(200,300)"/>
        """, other='<circuit name="Good"/>').read_bytes()
        with Project.open(self.path) as doc:
            report = doc.check()
            self.assertFalse(report.ok)
            self.assertEqual(report.revision, doc.revision)
            self.assertEqual(report.circuits, ("main", "Good"))
            self.assertEqual(len(report.errors), 4)
            errors = {d.code: d for d in report.errors}
            self.assertEqual(set(errors), {"MISSING_SUBCIRCUIT", "WIDTH_MISMATCH",
                                           "DANGLING_INPUT", "MULTIPLE_DRIVERS"})
            self.assertIn("Lost", errors["MISSING_SUBCIRCUIT"].message)
            self.assertEqual(errors["DANGLING_INPUT"].location, (180, 100))
            self.assertEqual(errors["DANGLING_INPUT"].port, 1)
            self.assertIn("4", errors["WIDTH_MISMATCH"].message)
            self.assertEqual(errors["MULTIPLE_DRIVERS"].bits, (0,))
            for d in errors.values():
                self.assertEqual(doc.main.component(d.component).id, d.component)
            self.assertTrue(doc.check(circuit="Good").ok)
            self.assertFalse(doc.dirty)
        self.assertEqual(self.call("check", self.path, code=1), report.to_dict())
        self.assertEqual(self.call("check", self.path, "--circuit", "Good")["circuits"], ["Good"])
        self.assertEqual(self.path.read_bytes(), before)

    def test_private_draft_check_rebinds_after_edits_and_apply(self):
        with patch.dict(os.environ, self.standalone), Project.new() as doc:
            with doc.edit() as draft:
                pin = draft.main.output("Y", (150, 20))
                bad = draft.check()
                self.assertEqual(bad.errors[0].component, pin.component.id)
                self.assertTrue(doc.check().ok)
                draft.main.connect(draft.main.input("A", (20, 20)), pin)
                self.assertTrue(draft.check().ok)
                self.assertNotEqual(draft.revision, bad.revision)
                doc.apply(draft)
            self.assertTrue(doc.check().ok)
            with doc.simulate(engine="rust") as sim:
                self.assertEqual(sim.set(A=1).read("Y"), 1)
                self.assertTrue(doc.check().ok)
                self.assertEqual(sim.read("Y"), 1)
        with self.assertRaises(SDKError) as closed:
            doc.check()
        self.assertEqual(closed.exception.code, "CLOSED")

    def test_rotated_child_is_checked_at_the_parent_terminal(self):
        with patch.dict(os.environ, self.standalone), Project.new() as doc, doc.edit() as draft:
            child = draft.add_circuit("Link")
            child.connect(child.input("D", (40, 80)), child.output("Q", (260, 80)))
            c = draft.main
            unit = c.place(child, (200, 140), facing="north")
            d = unit["D"]
            issue, = draft.check().errors
            self.assertEqual((issue.component, issue.port, issue.location), (unit.id, d.index, d.location))
            c.connect(c.input("A", (200, 290)), d)
            self.assertEqual(draft.check().diagnostics, ())

    def test_custom_symbol_uses_pin_bindings_and_detects_one_broken_line(self):
        child = """<circuit name="Unit">
            <appear>
                <circ-port x="196" y="126" width="8" height="8" pin="260,80"/>
                <circ-port x="96" y="126" width="8" height="8" pin="40,80"/>
                <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
            </appear>
            <comp name="Pin" lib="w" loc="(40,80)"/>
            <comp name="Pin" lib="w" loc="(260,80)"><a name="output" val="true"/></comp>
            <wire from="(40,80)" to="(260,80)"/>
        </circuit>"""
        parent = """
            <comp name="Unit" loc="(100,100)"/>
            <comp name="Pin" lib="w" loc="(20,130)"/>
            <comp name="Pin" lib="w" loc="(300,130)"><a name="output" val="true"/></comp>
            <wire from="(20,130)" to="(100,130)"/>"""
        connected = parent + '<wire from="(200,130)" to="(300,130)"/>'
        self.assertEqual(self.check(connected, other=child).diagnostics, ())
        good = self.home / "connected.circ"
        good.write_bytes(self.path.read_bytes())
        broken, = self.check(parent, other=child).errors
        self.assertEqual((broken.code, broken.location), ("DANGLING_INPUT", (300, 130)))
        change = self.call("diff", good, self.path)
        self.assertEqual(change["driver_changes"], [
            {"receiver": ["c300_130", 0], "before": [[["c100_100", 1, 0]]], "after": [[]]}])
        bad_binding = child.replace('pin="260,80"', 'pin="260,90"')
        invalid, = self.check(connected, other=bad_binding).diagnostics
        self.assertEqual(invalid.code, "INCOMPLETE")
        self.assertEqual(self.call("diff", good, self.path, code=2)["error"]["code"], "OBSERVATION")
        # A valid symbol does not excuse an unresolvable part in the child.
        damaged = child.replace('</circuit>', '<comp name="Missing" loc="(90,300)"/></circuit>')
        self.write(connected, other=damaged)
        self.assertEqual(self.call("diff", good, self.path, code=2)["error"]["code"], "OBSERVATION")

    def test_offline_register_diff_does_not_supply_editor_observations(self):
        original = EXAMPLES / "register.circ"
        with patch.dict(os.environ, self.standalone), Project.open(original) as doc:
            old = doc.main.snapshot()
            with doc.edit() as draft:
                old.diff(draft.main).assert_preserved()
            with self.assertRaises(SDKError) as partial:
                _ = doc.main.width_errors
            self.assertEqual(partial.exception.code, "OBSERVATION")
            stale = {"snapshotOnly": True, "circuit": "main", "revision": "stale"}
            with patch.object(doc, "_request", return_value=stale), self.assertRaises(SDKError) as mismatch:
                doc.main.snapshot()
            self.assertEqual(mismatch.exception.code, "PROTOCOL")
        self.path.write_text(original.read_text(encoding="utf-8").replace(
            '<wire from="(280,120)" to="(280,220)"/>', ''), encoding="utf-8")
        change = self.call("diff", original, self.path)
        self.assertEqual(change["interfaces"], [])
        self.assertEqual(change["removed_wires"], [[[280, 120], [280, 220]]])
        self.assertEqual(change["driver_changes"], [
            {"receiver": ["c300_100", 2], "before": [[["c80_220", 0, 0]]], "after": [[]]}])
        self.assertEqual(len(change["splits"]), 1)
        # Reject unresolved, conflicting and overlapping data even on a self-diff.
        for extra in (
            '<comp lib="0" name="Probe" loc="(40,330)"/>',
            '<comp lib="0" name="Pin" loc="(140,100)"/>',
            '<wire from="(100,100)" to="(120,100)"/>',
        ):
            with self.subTest(extra=extra):
                self.path.write_text(original.read_text(encoding="utf-8").replace(
                    '</circuit>', extra + '</circuit>'), encoding="utf-8")
                error = self.call("diff", self.path, self.path, code=2)["error"]
                self.assertEqual(error["code"], "OBSERVATION")

    def test_passive_probe_on_driven_bus_does_not_declare_a_terminal_width(self):
        register = (EXAMPLES / "register.circ").read_text(encoding="utf-8")
        self.path.write_text(register.replace(
            '</circuit>', '<comp lib="0" name="Probe" loc="(340,100)"/></circuit>'), encoding="utf-8")
        self.assertEqual(self.call("check", self.path)["diagnostics"], [])
        error = self.call("diff", self.path, self.path, code=2)["error"]
        self.assertEqual(error["code"], "UNRESOLVED")

    def test_fixed_orientation_with_conflicting_facing_is_not_certified(self):
        self.write('<comp lib="m" name="Register" loc="(300,200)">'
                   '<a name="facing" val="north"/></comp>')
        issue, = self.call("check", self.path, code=1)["diagnostics"]
        self.assertEqual(issue["code"], "INCOMPLETE")
        self.assertIn("facing", issue["message"])
        self.assertIn("facing", self.call("diff", self.path, self.path, code=2)["error"]["message"])

    def test_diagnostics_use_sdk_port_indices_for_plexers_and_storage(self):
        report = self.check("""
            <comp lib="p" name="Multiplexer" loc="(300,200)"/>
            <comp lib="m" name="D Flip-Flop" loc="(300,300)"/>
        """, extra='<lib name="p" desc="#Plexers"/>')
        # The multiplexer has two data inputs, select, optional enable, output.
        # The D flip-flop has data first and clock last.
        self.assertEqual({(d.location, d.port) for d in report.errors}, {
            ((270, 190), 0), ((270, 210), 1), ((280, 220), 2),
            ((240, 340), 0), ((240, 300), 5),
        })

    def test_crossing_is_not_a_junction_until_both_lines_are_split(self):
        cross = """
            <comp name="Pin" lib="w" loc="(20,100)"/>
            <comp name="Pin" lib="w" loc="(80,20)"/>
            <wire from="(20,100)" to="(80,100)"/>
            <wire from="(80,100)" to="(200,100)"/>
            <wire from="(80,20)" to="(80,200)"/>"""
        self.assertEqual(self.check(cross).diagnostics, ())
        joined = cross.replace('to="(80,200)"', 'to="(80,100)"/><wire from="(80,100)" to="(80,200)"')
        self.assertEqual([d.code for d in self.check(joined).errors], ["MULTIPLE_DRIVERS"])

    def test_splitter_partial_bus_and_conflicting_branch(self):
        drawing = """
            <comp lib="w" name="Pin" loc="(40,100)">
              <a name="width" val="2"/><a name="output" val="true"/>
            </comp>
            <wire from="(40,100)" to="(140,100)"/>
            <comp lib="w" name="Splitter" loc="(140,100)">
              <a name="incoming" val="2"/><a name="fanout" val="2"/>
            </comp>
            <comp lib="w" name="Pin" loc="(160,80)"/>"""
        report = self.check(drawing)
        self.assertEqual([(d.code, d.bits) for d in report.errors], [("DANGLING_INPUT", (1,))])
        drawing += '<comp lib="w" name="Pin" loc="(160,90)"/>'
        self.assertEqual(self.check(drawing).diagnostics, ())
        straight = self.home / "straight.circ"
        straight.write_bytes(self.path.read_bytes())
        self.write(drawing.replace('<a name="incoming"', '<a name="bit0" val="1"/>'
                                   '<a name="bit1" val="0"/><a name="incoming"'))
        change = self.call("diff", straight, self.path)
        self.assertFalse(change["added_wires"] or change["removed_wires"] or change["interfaces"])
        self.assertEqual((len(change["splits"]), len(change["joins"])), (2, 2))
        low, high = [["c160_80", 0, 0]], [["c160_90", 0, 0]]
        self.assertEqual(change["driver_changes"], [
            {"receiver": ["c40_100", 0], "before": [low, high], "after": [high, low]}])
        conflict = drawing + """
            <comp lib="w" name="Pin" loc="(80,100)"><a name="width" val="2"/></comp>"""
        self.assertEqual([d.code for d in self.check(conflict).errors], ["MULTIPLE_DRIVERS"] * 2)

    def test_loose_wire_on_an_ignored_gate_input_and_strict_gate_option(self):
        drawing = """
            <comp lib="g" name="AND Gate" loc="(200,100)"><a name="inputs" val="3"/></comp>
            <comp lib="w" name="Pin" loc="(170,100)"/>"""
        self.assertTrue(self.check(drawing).ok)
        loose = drawing + '<wire from="(20,110)" to="(170,110)"/>'
        self.assertEqual([(d.code, d.location) for d in self.check(loose).errors],
                         [("DANGLING_INPUT", (170, 110))])
        pair = self.check(drawing.replace('val="3"', 'val="2"').replace('(170,100)', '(170,90)'))
        self.assertEqual([d.code for d in pair.warnings], ["DANGLING_INPUT"])
        self.assertTrue(pair.ok)
        strict = self.check(drawing, options='<a name="gateUndefined" val="error"/>')
        self.assertEqual(len(strict.errors), 2)

    def test_conditional_shared_bus_and_fixed_level_conflict(self):
        bus = """
            <comp lib="g" name="Controlled Buffer" loc="(200,100)"/>
            <comp lib="w" name="Pin" loc="(180,100)"/>
            <comp lib="w" name="Pin" loc="(190,110)"/>
            <comp lib="g" name="Controlled Buffer" loc="(200,200)"/>
            <comp lib="w" name="Pin" loc="(180,200)"/>
            <comp lib="w" name="Pin" loc="(190,210)"/>
            <wire from="(200,100)" to="(200,200)"/>"""
        report = self.check(bus)
        self.assertTrue(report.ok)
        self.assertEqual([d.code for d in report.warnings], ["MULTIPLE_DRIVERS"])
        bus += """
            <comp lib="w" name="Ground" loc="(200,120)"/>
            <comp lib="w" name="Power" loc="(200,160)"/>"""
        self.assertEqual([d.code for d in self.check(bus).errors], ["MULTIPLE_DRIVERS"])

    def test_independent_subcircuit_and_tunnel_sources(self):
        tunnel = """
            <comp name="Tunnel" lib="w" loc="(80,80)"><a name="label" val="A"/></comp>
            <comp name="Tunnel" lib="w" loc="(180,80)"><a name="label" val="A"/></comp>
            <comp name="Pin" lib="w" loc="(80,80)"/>"""
        other = """<circuit name="other"><comp name="Pin" lib="w" loc="(80,80)"/>
            <comp name="Pin" lib="w" loc="(180,80)"><a name="output" val="true"/></comp>
            </circuit>"""
        report = self.check(tunnel + '<comp name="Pin" lib="w" loc="(180,80)"/>', other=other)
        self.assertEqual({(d.circuit, d.code) for d in report.errors},
                         {("main", "MULTIPLE_DRIVERS"), ("other", "DANGLING_INPUT")})

    def test_unsupported_data_never_silently_passes_or_loads_an_external_library(self):
        report = self.check('<comp name="Unrecognized" lib="w" loc="(80,80)"/>')
        self.assertFalse(report.ok)
        self.assertEqual(report.errors[0].code, "INCOMPLETE")
        self.path.write_text(self.path.read_text(encoding="utf-8").replace("2.16.2.2", "9.0"), encoding="utf-8")
        self.assertEqual(self.call("check", self.path, code=1)["diagnostics"][0]["code"], "INCOMPLETE")
        self.write('<comp name="Pin" lib="x" loc="(80,80)"/>',
                   extra='<lib desc="jar#never.jar#Unknown" name="x"/>')
        self.assertEqual(self.call("check", self.path, code=2)["error"]["code"], "UNTRUSTED_LIBRARY")
        self.assertEqual(self.call("inspect", self.path)["circuits"][0]["pins"], [])
        with Project.new() as doc, patch.object(doc, "_request", return_value={"circuit": "main"}):
            with self.assertRaises(SDKError) as old:
                doc.check()
            self.assertEqual(old.exception.code, "PROTOCOL")

    def test_json_cli_contract_and_real_samples(self):
        inverter = EXAMPLES / "inverter.circ"
        for path in (inverter, EXAMPLES / "register.circ"):
            data = self.call("check", path)
            self.assertTrue(data["ok"])
            self.assertEqual(data["diagnostics"], [])
        self.assertEqual(self.call("diff", inverter, inverter)["modified"], [])
        cases = self.home / "输入.json"
        for expected in (1, 0):
            cases.write_text(json.dumps([{"inputs": {"A": 0}, "expected": {"Y": expected}}]))
            outcome = self.call("check", inverter, cases, "--before", inverter, code=1 - expected)
            self.assertEqual(outcome["passed"], expected)
        self.write('<comp name="Pin" lib="w" loc="(20,10)"><a name="label" val="测试"/></comp>')
        self.assertEqual(self.call("inspect", self.path)["circuits"][0]["pins"][0]["name"], "测试")
        self.assertEqual(self.call("diff", inverter, self.path)["added"][0]["attributes"]["label"], "测试")
        missing = self.home / "absent.circ"
        self.path.write_text("<broken", encoding="utf-8")
        for command in ("check", "inspect", "diff"):
            for args in ([], ["--bad-flag"], [missing], [self.path], [inverter, "--circuit", "missing"]):
                if command == "diff" and args and not str(args[0]).startswith("--"):
                    args = [inverter, *args]
                with self.subTest(command=command, args=args):
                    self.assertEqual(set(self.call(command, *args, code=2)["error"]), {"code", "message"})
