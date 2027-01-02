"""One timing plan crosses processes, engine selection and document edits."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from compatibility_readers import installed
from vibelogisim import Failure, Project, SDKError, Sequence, Vectors


def register(*, source="2.16.2.2", external=False, delay=1):
    def pin(y, label, width=1):
        return f'''<comp lib="0" name="Pin" loc="(70,{y})">
          <a name="tristate" val="false"/><a name="width" val="{width}"/>
          <a name="label" val="{label}"/></comp>'''

    clock = pin(140, "C") if external else f'''<comp lib="0" name="Clock" loc="(70,140)">
      <a name="lowDuration" val="{delay}"/></comp>'''
    return f'''<project source="{source}" version="1.0">
      <lib name="0" desc="#Wiring"/><lib name="4" desc="#Memory"/>
      <main name="main"/><circuit name="main">
      {pin(120, "D", 8)}{pin(130, "Enable")}{clock}{pin(180, "Reset")}
      <comp lib="4" name="Register" loc="(230,120)">
        <a name="width" val="8"/><a name="trigger" val="rising"/>
        <a name="Select" val="low"/></comp>
      <comp lib="0" name="Pin" loc="(320,120)"><a name="width" val="8"/>
        <a name="output" val="true"/><a name="label" val="Q"/></comp>
      <wire from="(70,120)" to="(200,120)"/><wire from="(70,130)" to="(200,130)"/>
      <wire from="(70,140)" to="(210,140)"/><wire from="(70,180)" to="(220,180)"/>
      <wire from="(220,140)" to="(220,180)"/><wire from="(230,120)" to="(320,120)"/>
      </circuit></project>'''


def plan(values, events=(), **initial):
    return dict(ticks=len(values)-1, inputs=dict(D=6, Enable=1, Reset=0, **initial),
                events=[dict(tick=t, input=k, value=v) for t, k, v in events],
                watches=[dict(component="c230_120", port=0,
                              expected=[dict(tick=i, value=v) for i, v in enumerate(values)])])


class SequenceTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "input.circ"
        self.shared = self.path.with_name("计时.json")

    def project(self, **options):
        self.path.write_text(register(**options), encoding="utf-8")
        return Project.open(self.path)

    def test_two_six_of_eight_results_and_a_verified_repair(self):
        Sequence(plan([0] * 4 + [6] * 4)).save(self.shared)
        with self.project(delay=2) as doc, doc.edit() as d:
            spec = Sequence.load(self.shared)
            early = spec.check(doc.main)
            self.assertEqual("rust", early.engine)
            self.assertTrue(early.clocked)
            d.main.one("Clock").update(lowDuration="6")
            late = spec.check(d.main)
            self.assertEqual((6, 6), (early.passed, late.passed))
            delta = early.compare(late)
            self.assertEqual([2, 3], [x.before.tick for x in delta.fixed])
            self.assertEqual([4, 5], [x.after.tick for x in delta.regressed])
            self.assertEqual(4, len(delta.kept))
            self.assertFalse(delta.incomparable)
            json.dumps(delta.to_dict())
            self.assertEqual(2, len(early.compare(early).still_failed))
            failure = early.failed[0].failure()
            self.assertEqual((2, 0, "00000110"), (failure.ticks, failure.expected, failure.actual))
            self.assertEqual(failure.port(doc), doc.main.one("Register").out)
            self.assertEqual("rust", failure.source.engine)
            raw = failure.to_json()
            self.assertNotIn(str(self.path), raw)
        with Project.open(self.path) as doc, doc.edit() as repair:
            failure = Failure.from_json(raw)
            self.assertEqual(failure.actual, failure.replay(doc, limit=2).bits(failure.signal))
            repair.main.one("Clock").update(lowDuration="4")
            corrected = spec.check(repair.main)
            self.assertEqual(8, corrected.passed)
            self.assertEqual(2, len(early.compare(corrected).fixed))
            doc.apply(repair)
            with self.assertRaises(SDKError) as stale:
                failure.port(doc)
            self.assertEqual("STALE_REVISION", stale.exception.code)
            doc.save()
        with Project.open(self.path) as doc:
            final = Sequence.load(self.shared).check(doc.main)
            self.assertEqual(8, len(corrected.compare(final).kept))
            self.assertEqual("passed", final.status)
            self.assertEqual(final.samples, spec.check(doc.main, engine="compatibility").samples)

    def test_tick_before_events_reset_then_release(self):
        p = plan([0, 6, 0, 0, 0, 9], [(3, "Reset", 0), (1, "D", 9), (2, "Reset", 1)])
        p["watches"].append(dict(component="c70_120", port=0))
        with self.project() as doc:
            for engine in ("rust", "compatibility"):
                report = Sequence(p).check(doc.main, engine=engine)
                self.assertEqual((6, 6), (report.passed, report.total))
                self.assertEqual([6, 9, 9, 9, 9, 9], [s.read("c70_120:0") for s in report.samples])
                data = report.to_dict()
                self.assertEqual(5, data["throughTick"])
                self.assertEqual(6, data["checks"][1]["value"])
                self.assertEqual(9, data["samples"][1]["signals"]["c70_120:0"]["value"])
                self.assertFalse(data["oscillating"])
                self.assertEqual(((1, {"D": 9}),), report.samples[1].source.batches)
            for w in p["watches"]:
                w.pop("expected", None)
            raw = Sequence(p).check(doc.main)
            self.assertEqual("unchecked", raw.status)
            self.assertEqual(0, raw.total)
            self.assertTrue(raw.completed)
            self.assertEqual(6, len(raw.samples))

    def test_external_clock_and_same_slot_order_are_evidence(self):
        events = [(0, "C", 0), (1, "D", 9), (1, "C", 1)]
        for source, engine in (("2.15.0.2", "rust"), ("2.15.0.2", "compatibility"),
                               ("2.16.1.4", "rust"), ("2.16.1.4", "compatibility")):
            if not installed(source):
                continue
            with self.subTest(source=source, engine=engine), self.project(source=source, external=True) as doc:
                spec = Sequence(plan([0, 9, 9], events, C=1))
                other = Sequence(plan([0, 9, 9], events[::-1], C=1))
                a = spec.check(doc.main, engine=engine)
                b = other.check(doc.main, engine=engine)
                self.assertFalse(a.clocked)
                self.assertEqual((3, 1), (a.passed, b.passed))
                self.assertEqual([0, 0, 0], [s.ticks for s in a.samples])
                self.assertEqual([0, 1, 2], [s["tick"] for s in a.to_dict()["samples"]])
                delta = a.compare(b)
                self.assertEqual(1, len(delta.kept))
                self.assertEqual(["INPUTS", "INPUTS"], [x.reason for x in delta.incomparable])
                self.assertFalse(delta.regressed)
                bad = b.failed[0]
                self.assertEqual((1, 6), (bad.tick, bad.value))
                recorded = Failure.from_json(bad.failure().to_json())
                self.assertEqual(0, recorded.ticks)
                self.assertEqual(1, recorded.source.initial["C"])
                self.assertEqual(((0, {"C": 0}), (0, {"C": 1}), (0, {"D": 9})),
                                 recorded.source.batches)
                self.assertEqual(6, recorded.replay(doc, limit=0).read(bad.signal))
                with self.assertRaises(TypeError):
                    recorded.source.initial["C"] = 0
                with bad.sample.fork(doc, limit=0) as run:
                    run.set(C=0)
                    self.assertEqual(9, run.set(C=1).read(bad.signal))

    def test_high_at_power_on_is_not_an_edge_even_after_reset_or_another_vector(self):
        initial = dict(D=6, C=1, Enable=1, Reset=0)
        vectors = Vectors([dict(inputs={**initial, "C": c, "D": d}, expected={"Q": 0})
                           for c, d in ((1, 6), (0, 9), (1, 2))])
        with self.project(external=True) as doc:
            for engine in ("rust", "compatibility"):
                rows = vectors.check(doc.main, engine=engine)
                self.assertEqual(3, rows.passed)
                self.assertEqual(2, rows.rows[-1].sample.source.initial["D"])
                self.assertFalse(rows.rows[-1].sample.source.batches)
                with doc.simulate(engine=engine, initial=initial) as run:
                    self.assertEqual(0, run.sample.read("Q"))
                    record = json.loads(run.sample.failure("Q", 6).to_json())
                    self.assertEqual(2, record["version"])
                    for malformed in ({"version": 1}, {"initial": {"C": False}},
                                      {"initial": {"missing": 1}}, {"initial": None}):
                        with self.assertRaises(ValueError):
                            Failure.from_json(json.dumps(record | malformed))
                    run.set(C=0)
                    self.assertEqual(6, run.set(C=1).read("Q"))
                    for invalid in ({"D": 256}, {"missing": 0}):
                        with self.assertRaises(SDKError):
                            run.reset(initial=invalid)
                        self.assertEqual(6, run.read("Q"))
                    restart = run.reset(initial={**initial, "D": 42})
                    self.assertEqual(0, restart.read("Q"))
                    self.assertEqual(42, restart.source.initial["D"])
                    run.set(C=0)
                    self.assertEqual(42, run.set(C=1).read("Q"))
                    self.assertEqual(initial, run.reset().source.initial)
                    self.assertEqual(0, run.read("Q"))

    def test_unknown_values_missing_port_and_changed_expectation(self):
        with Project.new() as doc, doc.edit() as d:
            y = d.main.output("Y", (210, 80))
            p = dict(ticks=1, watches=[dict(component=y.component.id, port=0,
                                            expected=[dict(tick=0, value=0)])])
            report = Sequence(p).check(d.main)
            self.assertEqual(("failed", "x", None),
                             (report.status, report.failed[0].bits, report.failed[0].value))
            self.assertEqual("x", report.failed[0].failure().actual)
            self.assertEqual((None, None), report.trace((y.component.id, 0)))
            self.assertEqual(("x", "x"), report.trace((y.component.id, 0), bits=True))
            p["watches"][0]["expected"][0]["value"] = 1
            delta = report.compare(Sequence(p).check(d.main))
            self.assertEqual("EXPECTATION", delta.incomparable[0].reason)
            p["watches"][0]["port"] = 5
            missing = Sequence(p).check(d.main)
            self.assertEqual("incomplete", missing.status)
            self.assertEqual("NOT_FOUND", missing.error)
            self.assertIsNone(missing.to_dict()["throughTick"])
            self.assertEqual(1, len(missing.unavailable))
            self.assertFalse(missing.samples)
            self.assertFalse(missing.failed)

    def test_named_output_survives_moving_the_pin_but_not_a_changed_interface(self):
        data = plan([0, 6])
        data["watches"] = [dict(pin="Q", expected=data["watches"][0]["expected"])]
        spec = Sequence(data)
        with self.project() as doc:
            original = spec.check(doc.main)
            self.assertEqual(original.passed, 2)
            self.assertEqual(original.trace("Q"), (0, 6))
            self.assertEqual(original.rows[-1].component, "c320_120")
        moved = register().replace("(320,120)", "(370,120)")
        self.path.write_text(moved, encoding="utf-8")
        with Project.open(self.path) as doc:
            report = spec.check(doc.main)
            self.assertEqual(report.passed, 2)
            self.assertEqual(report.rows[-1].component, "c370_120")
            self.assertEqual(report.to_dict()["checks"][0]["pin"], "Q")
            self.assertEqual(len(original.compare(report).kept), 2)
            self.assertEqual(spec.to_dict(), data)
            mixed = Sequence(dict(data, watches=[*data["watches"], dict(component="c370_120", port=0)]))
            self.assertEqual(mixed.check(doc.main).error, "DUPLICATE_PORT")
            wrong = Sequence(dict(data, watches=[dict(pin="D")]))
            self.assertEqual(wrong.check(doc.main).error, "NOT_OUTPUT")
        self.path.write_text(moved.replace('val="Q"', 'val="N"'), encoding="utf-8")
        with Project.open(self.path) as doc:
            missing = spec.check(doc.main)
            self.assertEqual(missing.error, "NOT_FOUND")
            self.assertEqual(len(original.compare(missing).incomparable), 2)
            self.assertIsNone(missing.rows[0].component)
        for invalid in ([dict(pin="Q", port=0)], [dict(pin="Q", component="c370_120")],
                        [dict(pin="")], [dict(pin="a" * 129)], [dict(pin="Q"), dict(pin="Q")]):
            with self.assertRaises(ValueError):
                Sequence(dict(data, watches=invalid))

    def test_strict_format_and_export_to_new_files_only(self):
        s = plan([0, 6])
        v = [dict(inputs={"A": 1}, expected={"Q": 1})]
        for cls, export, content in ((Sequence, "to_dict", s), (Vectors, "to_list", v)):
            path = self.path.with_suffix("." + cls.__name__ + ".json")
            obj = cls(content)
            obj.save(path)
            self.assertEqual(content, getattr(cls.load(path), export)())
            detached = getattr(obj, export)()
            detached.clear()
            self.assertEqual(content, getattr(obj, export)())
            self.path.write_text("keep", encoding="utf-8")
            with self.assertRaises(FileExistsError):
                obj.save(self.path)
            self.assertEqual("keep", self.path.read_text(encoding="utf-8"))
            repeated = json.dumps(content).replace('"inputs":', '"inputs": {}, "inputs":')
            self.path.write_text(repeated, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Duplicate JSON field"):
                cls.load(self.path)
        e = dict(tick=0, input="D", value=3)
        watch = s["watches"][0]
        for invalid in ({"ticks": True}, {"ticks": 0}, {"ticks": 2049}, {"script": "test"},
                        {"watches": []}, {"watches": [watch, watch]}, {"watches": [dict(watch, port=-1)]},
                        {"events": [e, e]}, {"events": [dict(e, input="missing")]},
                        {"events": [dict(e, tick=2)]}, {"events": [dict(e, value=1 << 32)]},
                        {"watches": [dict(watch, expected=watch["expected"] * 2)]}):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                Sequence(s | invalid)

    def test_a_failed_vector_can_also_lose_a_previously_correct_output(self):
        with Project.new() as doc, doc.edit() as draft:
            c = draft.main
            c.connect(c.input("A", (60, 140)), c.output("X", (280, 140)))
            c.connect(c.input("B", (60, 220)), c.output("Y", (280, 220)))
            vectors = Vectors([dict(inputs={"A": 1, "B": 0}, expected={"X": 0, "Y": 0})])
            before = vectors.check(c)
            c.replace_input(c.pin("X")[0], c.pin("B").out)
            c.replace_input(c.pin("Y")[0], c.pin("A").out)
            after = vectors.check(c)
            row, = before.compare(after).still_failed
            self.assertEqual(("X",), row.fixed_outputs)
            self.assertEqual(("Y",), row.regressed_outputs)
            self.assertEqual(["Y"], row.to_dict()["regressedOutputs"])
