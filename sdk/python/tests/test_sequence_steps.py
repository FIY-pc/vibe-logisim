"""Portable timing plans keep propagation boundaries and independent checks."""
import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import CircuitTest, Failure, Project, Sequence


def parallel_registers(c):
    """Sample the same signal directly and through two inverters."""
    data = c.input("D", (60, 80))
    clk = c.input("C", (60, 180))
    first = c.place("NOT Gate", (190, 260), library="#Gates")
    second = c.place("NOT Gate", (270, 260), library="#Gates")
    c.connect(data, first.inputs[0])
    c.connect(first.out, second.inputs[0])
    for label, source, y in (("Fast", data, 80), ("Slow", second.out, 260)):
        reg = c.place("Register", (370, y), library="#Memory", width="1", trigger="rising")
        c.connect(source, reg["d"])
        c.connect(clk, reg["clock"])
        c.connect(reg.out, c.output(label, (480, y)))


def capture(step):
    return Sequence.from_steps(inputs={"D": 0, "C": 0}, steps=[step],
                               expected={"Fast": {1: 1}, "Slow": {1: 0}})


class TimingSteps(unittest.TestCase):
    def test_single_drive_has_a_different_result_from_both_orders(self):
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            reports = []
            for step, bits in (({"D": 1, "C": 1}, "10"), ({"C": 1, "D": 1}, "10"),
                               (({"D": 1}, {"C": 1}), "11"), (({"C": 1}, {"D": 1}), "00")):
                spec = capture(step)
                report = spec.check(draft.main, engine="compatibility")
                reports.append(report)
                self.assertTrue(report.completed)
                self.assertEqual(bits, "".join(row.bits for row in report.rows))
                self.assertEqual(tuple(spec.steps())[-1].batches,
                                 tuple(b for _, b in report.samples[1].source.batches))
            self.assertEqual(2, len(reports[0].compare(reports[1]).kept))
            for other in reports[2:]:
                delta = reports[0].compare(other)
                self.assertEqual(["INPUTS", "INPUTS"], [row.reason for row in delta.incomparable])
            wide = capture({"D": 1, "C": 2}).check(draft.main)
            self.assertEqual(("WIDTH", ()), (wide.error, wide.samples))

    def test_file_failed_prefix_replay_and_cli_keep_the_batch(self):
        spec = capture({"D": 1, "C": 1}).with_expected("Slow", {1: 1}).append({"C": 0})
        with TemporaryDirectory() as folder:
            path, case, short = [Path(folder) / name for name in ("dual.circ", "full.json", "short.json")]
            spec.save(case)
            with Project.new() as doc, doc.edit() as draft:
                parallel_registers(draft.main)
                doc.apply(draft)
                doc.save(path)
            with Project.open(path) as doc:
                loaded = Sequence.load(case)
                self.assertEqual(spec.to_dict(), loaded.to_dict())
                report = loaded.check(doc.main, engine="compatibility")
                row, = report.failed
                failure = Failure.from_json(row.failure().to_json())
                self.assertEqual(((0, {"D": 1, "C": 1}),), failure.source.batches)
                self.assertEqual(0, failure.replay(doc, limit=0).read(row.signal))
                CircuitTest.from_failure(report).save(short)
            isolated = CircuitTest.load(short).cases.to_dict()
            self.assertEqual(1, isolated["ticks"])
            self.assertEqual([{"tick": 1, "values": {"D": 1, "C": 1}}], isolated["events"])
            self.assertEqual([dict(pin="Slow", expected=[dict(tick=1, value=1)])], isolated["watches"])
            result = subprocess.run([sys.executable, "-B", "-m", "vibelogisim", "check", path,
                                     short, "--engine", "compatibility", "--json"],
                                    capture_output=True, text=True, encoding="utf-8", timeout=60)
            self.assertEqual(1, result.returncode, (result.stdout, result.stderr))
            self.assertEqual(0, json.loads(result.stdout)["checks"][0]["value"])

    def test_extend_at_an_edge_then_revise_only_three_checks(self):
        original = Sequence.from_steps(
            inputs={"D": 5, "C": 1}, at_zero={"C": 0},
            steps=[(), {"C": 1}, {"D": 6}, {"C": 0}], expected={"Q": {2: 5, 3: 5, 4: 5}})
        case = original.with_initial(Enable=1)
        start, hold, edge, data, low = case.steps()
        self.assertTrue(start.falling("C"))
        self.assertFalse(hold.rising("C"))
        self.assertEqual((), hold.batches)
        self.assertTrue(low.falling("C"))
        self.assertEqual((5, 6), (data.before["D"], data.inputs["D"]))
        point, = (p for p in case.steps() if p.rising("C") and p.before_change("C")["Enable"])
        self.assertEqual(edge, point)
        extended = (case.prefix(point.tick)
                    .append({"D": 7}, expected=edge.expected)
                    .append({"D": 8}, expected=edge.expected)
                    .append({"C": 0}, expected=edge.expected)
                    .append({"C": 1}, expected={"Q": 8}))
        changed = extended.with_expected("Q", {3: 7, 4: 8, 5: 8})
        self.assertEqual(extended.to_dict()["events"], changed.to_dict()["events"])
        self.assertEqual([5, 5, 5, 5, 8], [s.expected["Q"] for s in extended.steps() if s.expected])
        self.assertEqual([5, 7, 8, 8, 8], [s.expected["Q"] for s in changed.steps() if s.expected])
        self.assertEqual((4, {"D": 5, "C": 1}), (original.ticks, original.initial))
        for item in (edge.before, edge.inputs, edge.batches[0], edge.expected):
            with self.assertRaises(TypeError):
                item["x"] = 0

    def test_single_pin_batch_and_legacy_event_compare_by_effect(self):
        spec = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}, ()], expected={"Y": {1: 0, 2: 0}})
        raw = spec.to_dict()
        raw["events"] = [{"tick": 1, "values": {"A": 1}}]
        with Project.new() as doc, doc.edit() as d:
            c = d.main
            c.connect(c.input("A", (60, 100)), c.output("Y", (250, 100)))
            grouped = Sequence(raw).check(c, engine="rust")
            self.assertEqual(2, len(grouped.compare(spec.check(c, engine="rust")).still_failed))
            self.assertEqual(raw["events"], CircuitTest.from_failure(grouped).cases.to_dict()["events"])
            changed = spec.prefix(1).append({"A": 0}, expected={"Y": 0}).check(c, engine="rust")
            for a, b in ((grouped, changed), (changed, grouped)):
                delta = a.compare(b)
                self.assertEqual([1], [row.before.tick for row in delta.still_failed])
                self.assertEqual(["INPUTS"], [row.reason for row in delta.incomparable])

    def test_order_at_zero_sparse_targets_and_single_pin_spellings(self):
        raw = dict(ticks=2, inputs={"D": 0, "C": 0}, watches=[{"pin": "Q"}, {"component": "c", "port": 0}],
                   events=[dict(tick=2, values={"C": 0}), dict(tick=0, values={"C": 1}),
                           dict(tick=0, input="D", value=1)])
        s = Sequence(raw).with_expected(("c", 0), {0: 2})
        start, _, _ = s.steps()
        self.assertTrue(start.rising("C"))
        self.assertEqual(({"C": 1}, {"D": 1}), start.batches)
        self.assertEqual({("c", 0): 2}, start.expected)
        self.assertEqual(raw["events"], s.to_dict()["events"])
        self.assertEqual([dict(tick=3, values={"C": 1, "D": 0})],
                         s.append({"C": 1, "D": 0}).to_dict()["events"][3:])
        self.assertEqual([dict(tick=3, input="C", value=1), dict(tick=3, input="D", value=0)],
                         s.append({"C": 1}, {"D": 0}).to_dict()["events"][3:])
        self.assertEqual([], s.append().to_dict()["events"][3:])
        self.assertEqual(s.to_dict()["watches"], s.prefix(1).to_dict()["watches"])
        with self.assertRaises(ValueError):
            s.with_expected(("c", False), {1: 1})
        with self.assertRaises(ValueError):
            s.with_expected("Q", {True: 1})
        with self.assertRaises(ValueError):
            s.append(expected={"Missing": 1})

    def test_control_values_before_the_edge_exclude_later_and_simultaneous_changes(self):
        s = Sequence.from_steps(inputs=dict(EN=0, CLR=1, C=0),
                                steps=[({"EN": 1}, {"C": 1}, {"CLR": 0}),
                                       {"C": 0, "EN": 0}, {"C": 1}],
                                expected={"Q": {}})
        zero, first, second, third = s.steps()
        self.assertTrue(first.rising("C"))
        self.assertEqual(dict(EN=1, CLR=1, C=0), first.before_change("C"))
        self.assertEqual(0, first.inputs["CLR"])
        self.assertEqual(1, second.before_change("C")["EN"])
        self.assertEqual(0, third.before_change("C")["EN"])
        with self.assertRaises(ValueError):
            zero.before_change("C")
        with self.assertRaises(TypeError):
            first.before_change("C")["EN"] = 1

    def test_reject_malformed_duplicate_and_excessive_drives(self):
        grouped = {"tick": 1, "values": {"D": 1, "C": 1}}
        single = {"tick": 1, "input": "C", "value": 0}
        raw = capture(grouped["values"]).to_dict()
        for events in ([grouped, single], [single, grouped], [grouped, grouped], [grouped | single],
                       [dict(grouped, input="C")], [dict(grouped, value=0)], [dict(grouped, tick=True)],
                       [dict(grouped, tick=2)], [dict(grouped, values={})], [dict(grouped, values=[])],
                       [dict(grouped, values={"Missing": 0})], [dict(grouped, values={"D": True})],
                       [dict(grouped, values={"D": -1})], [dict(grouped, values={"C": 1 << 32})]):
            with self.subTest(events=events), self.assertRaises(ValueError):
                Sequence(dict(raw, events=events))
        with TemporaryDirectory() as folder:
            path = Path(folder) / "case.json"
            path.write_text(json.dumps(raw).replace('"D": 1', '"D": 0, "D": 1'), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate JSON field"):
                Sequence.load(path)
        inputs = {f"I{n}": 0 for n in range(128)}
        spec = Sequence.from_steps(inputs=inputs, steps=[inputs] * 32, expected={"Q": {}})
        with self.assertRaisesRegex(ValueError, "4096"):
            spec.append({"I0": 1})
