"""One set of settled samples can answer several independent questions."""
from dataclasses import FrozenInstanceError
import unittest
from unittest.mock import patch

from test_sequence_steps import capture, parallel_registers
from vibelogisim import CircuitTest, Project, Record, SDKError, Sequence, Simulation
from vibelogisim._transport import Pipe


class TimingRecord(unittest.TestCase):
    def reject(self, code, call, *args):
        with self.assertRaises(SDKError) as error:
            call(*args)
        self.assertEqual(code, error.exception.code)

    def test_after_close_recheck_same_samples_and_isolate_each_failure(self):
        spec = capture({"D": 1, "C": 1}).append({"C": 0})
        other = spec.with_expected("Slow", {1: 1})
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            first = other.check(draft.main, engine="compatibility")
            fresh = spec.check(draft.main, engine="compatibility")
            self.assertNotEqual(first.samples[0].source.run, fresh.samples[0].source.run)
        with patch.object(Pipe, "request", side_effect=AssertionError("no backend")):
            actual = first.record
            self.assertIsInstance(actual, Record)
            self.assertEqual("failed", first.status)
            self.assertEqual((0, 1, 1), actual.trace("Fast"))
            self.assertEqual([0, 0, 0], [s.ticks for s in actual.samples])
            self.assertFalse(any(step.expected for step in actual.sequence.steps()))
            self.assertEqual(spec.to_dict()["events"], actual.sequence.to_dict()["events"])
            second = actual.check(spec)
            self.assertEqual(fresh.to_dict(), second.to_dict())
            self.assertIs(actual, second.record)
            self.assertIs(first.failed[0].sample, second.rows[1].sample)
            self.assertEqual("EXPECTATION", first.compare(second).incomparable[0].reason)
            self.assertFalse(first.compare(second).fixed)
            later = actual.check(spec.with_expected("Slow", {0: 1, 2: 1}))
            self.assertEqual([0, 2], [r.tick for r in later.failed])
            self.assertEqual(1, later.failed[0].failure().expected)
            self.assertEqual(0, CircuitTest.from_failure(later).cases.ticks)
            self.assertEqual(2, second.total)
            with self.assertRaises(FrozenInstanceError):
                actual.ticks = 4
            with self.assertRaises(TypeError):
                actual.targets[0]["pin"] = "Other"
            with self.assertRaises(TypeError):
                actual.samples[0].signals["new"] = "x"

    def test_revise_a_verdict_without_narrowing_or_restarting(self):
        case = capture({"D": 1, "C": 1}).with_expected("Slow", {0: 1, 1: 1}).with_expected("Fast", {0: 1})
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            report = case.check(draft.main, engine="compatibility")
        with patch.object(Pipe, "request", side_effect=AssertionError("no backend")):
            self.assertEqual([0, 0, 1], [r.tick for r in report.failed])
            change = {0: 0, 1: 0}
            revised = report.with_expected("Slow", change)
            self.assertEqual((3, 4), (revised.passed, revised.total))
            self.assertEqual("Fast", revised.failed[0].pin)
            self.assertEqual("passed", revised.with_expected("Fast", {0: 0}).status)
            self.assertEqual("failed", report.with_expected("Fast", {0: 0}).status)
            self.assertIs(report.record, revised.record)
            self.assertEqual(case.to_dict(), report.sequence.to_dict())
            self.assertEqual(revised.to_dict(), report.record.check(revised.sequence).to_dict())
            self.assertEqual(["EXPECTATION"] * 2, [r.reason for r in report.compare(revised).incomparable])
            subset = report.record.check(report.record.sequence.with_expected("Slow", change))
            self.assertEqual((2, 2), (subset.passed, subset.total))
            self.assertEqual(["REMOVED"] * 2, [r.reason for r in revised.compare(subset).incomparable])
            self.reject("WIDTH", revised.with_expected, "Fast", {1: 2})

    def test_reject_changed_history_even_with_equal_final_inputs(self):
        together = capture({"C": 1, "D": 1})
        early = capture(({"D": 1}, {"C": 1}))
        late = capture(({"C": 1}, {"D": 1}))
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            records = [case.run(draft.main, engine="compatibility") for case in (together, early, late)]
        self.assertEqual([(1, 0), (1, 1), (0, 0)],
                         [(r.trace("Fast")[1], r.trace("Slow")[1]) for r in records])
        self.assertEqual("passed", records[0].check(capture({"D": 1, "C": 1})).status)
        self.reject("INPUTS", records[0].check, early)
        self.reject("INPUTS", records[1].check, late)
        self.reject("INPUTS", records[1].check, early.with_initial(C=1))
        self.reject("DURATION", records[1].check, early.append())

    def test_observe_first_then_grade_a_subset_and_prefix(self):
        spec = Sequence.from_steps(inputs={"A": 0}, at_zero={"A": 1}, steps=[(), {"A": 0}],
                                   observe=["Y"])
        more = spec.with_observed("Y", ("driver", "Y"))
        question = spec.prefix(1).with_expected("Y", {0: 1, 1: 1})
        with Project.new() as doc, doc.edit() as draft:
            c = draft.main
            c.connect(c.input("A", (60, 100)), c.output("Y", (250, 100)))
            actual = more.run(c, engine="rust")
            direct = question.check(c, engine="rust")
        self.assertEqual(direct.to_dict(), actual.check(question).to_dict())
        report = actual.check(question)
        self.assertEqual((1, 1), report.trace("Y"))
        self.assertEqual((1, 1, 0), report.record.trace(("driver", "Y")))
        self.assertEqual("unchecked", actual.check(spec).status)
        revised = report.with_expected("Y", {0: 0})
        self.assertEqual(question.with_expected("Y", {0: 0}).to_dict(), revised.sequence.to_dict())
        self.assertEqual(2, len(revised.samples))
        self.assertEqual(3, len(revised.record.samples))
        with self.assertRaises(ValueError):
            report.with_expected(("driver", "Y"), {0: 1})
        self.assertEqual(2, len(report.samples))
        self.assertEqual(1, len(report.targets))
        self.assertIs(actual.samples[1], report.samples[1])
        self.reject("NOT_FOUND", report.trace, ("driver", "Y"))
        self.reject("NOT_OBSERVED", direct.record.check, more.prefix(1))
        different = spec.to_dict()
        different["events"][0]["value"] = 0
        self.reject("INPUTS", actual.check, Sequence(different))

    def test_unknown_is_a_measurement_and_a_missing_query_is_not(self):
        with Project.new() as doc, doc.edit() as draft:
            port = draft.main.output("Y", (210, 80))
            raw = port.component.id, 0
            case = Sequence.from_steps(inputs={}, steps=[()], expected={raw: {0: 2}})
            incomplete = case.check(draft.main)
            self.assertIsNone(incomplete.record)
            self.assertEqual(case.to_dict(), incomplete.sequence.to_dict())
            self.reject("UNAVAILABLE", incomplete.with_expected, raw, {0: 0})
            self.assertEqual(("incomplete", "WIDTH"), (incomplete.status, incomplete.error))
            actual = case.run(draft.main)
            missing = case.with_expected(raw, {0: 1}).with_observed("missing")
            self.reject("NOT_FOUND", missing.run, draft.main)
        self.assertEqual((None, None), actual.trace(raw))
        self.assertEqual(("x", "x"), actual.trace(raw, bits=True))
        self.assertEqual("x", actual.check(case.with_expected(raw, {0: 1})).failed[0].failure().actual)
        self.reject("WIDTH", actual.check, case)
        self.reject("NOT_OBSERVED", actual.check, actual.sequence.with_observed("Y"))

    def test_edit_during_sampling_does_not_relabel_previous_evidence(self):
        case = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}, ()], expected={"Y": {2: 1}})
        drive = Simulation.set

        def edit_after_drive(run, values):
            sample = drive(run, values)
            c.pin("Y").update(label="Z")
            return sample

        for engine in ("rust", "compatibility"):
            with self.subTest(engine=engine), Project.new() as doc, doc.edit() as draft:
                c = draft.main
                c.connect(c.input("A", (60, 100)), c.output("Y", (250, 100)))
                revision = draft.revision
                with patch.object(Simulation, "set", edit_after_drive):
                    record = case.run(c, engine=engine)
                self.assertNotEqual(revision, draft.revision)
                self.assertEqual(revision, record.revision)
                self.assertEqual(revision, record.check(case).revision)
                self.assertTrue(all(s.source.revision == revision for s in record.samples))
                self.assertEqual("NOT_FOUND", case.check(c, engine=engine).error)

    def test_auto_width_probe_uses_measured_width_and_rejects_absent_data(self):
        with Project.new() as doc, doc.edit() as draft:
            c = draft.main
            c.input("A", (40, 100), width=4)
            probe = c.place("Probe", (250, 100), library="#Wiring")
            target = probe.id, 0
            case = Sequence.from_steps(inputs={"A": 7}, steps=[()], expected={target: {1: 7}})
            self.assertEqual("UNRESOLVED", case.check(c, engine="compatibility").error)
            c.wire((40, 100), (250, 100))
            wide = case.with_expected(target, {0: 16})
            record = wide.run(c, engine="compatibility")
            self.assertEqual(("0111", "0111"), record.trace(target, bits=True))
            self.assertEqual("passed", record.check(case).status)
            self.assertEqual("passed", case.check(c, engine="compatibility").status)
            self.reject("WIDTH", record.check, wide)
            self.assertEqual("WIDTH", wide.check(c, engine="compatibility").error)

    def test_observation_limits_also_apply_to_additions(self):
        with self.assertRaises(ValueError):
            Sequence.from_steps(inputs={}, steps=[()], observe="LongName")
        with self.assertRaises(ValueError):
            Sequence.from_steps(inputs={}, steps=[()])
        plan = Sequence.from_steps(inputs={}, steps=[()] * 2048, observe=["A", "B", "C"])
        with self.assertRaises(ValueError):
            plan.with_observed("D")
