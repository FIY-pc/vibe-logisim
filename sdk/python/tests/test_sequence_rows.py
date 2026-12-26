"""One step per input row, retaining the current plan's measurements and verdicts."""
from dataclasses import FrozenInstanceError
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_sequence import register
from test_sequence_steps import parallel_registers
from vibelogisim import CircuitTest, Project, SDKError, Sequence
from vibelogisim._transport import Pipe
from vibelogisim.sequence import StepResult


class SequenceRows(unittest.TestCase):
    def reject(self, code, call, target):
        with self.assertRaises(SDKError) as error:
            call(target)
        self.assertEqual(code, error.exception.code)

    def test_one_pass_over_reused_mappings_preserves_sparse_checks_and_holds(self):
        driver, raw = ("driver", "Q"), ("c", 2)

        def rows():
            inputs, expected = {"D": 6, "C": 0}, {"Q": 0}
            yield inputs, expected
            inputs.update(D=9, C=1)
            expected.clear()
            yield inputs
            expected[driver] = 9
            yield inputs, expected
            yield {"C": 0, "D": 9}, {raw: 1, "Q": 9}

        plan = Sequence.from_rows(rows(), observe=iter(["Q", "Extra", driver, "Extra"]))
        explicit = Sequence.from_steps(inputs={"D": 6, "C": 0}, steps=[{"D": 9, "C": 1}, (), {"C": 0}],
                                       expected={"Q": {0: 0, 3: 9}, driver: {2: 9}, raw: {3: 1}},
                                       observe=["Extra"])
        self.assertEqual(explicit.to_dict(), plan.to_dict())
        with TemporaryDirectory() as folder:
            path = Path(folder) / "case.json"
            plan.save(path)
            self.assertEqual(list(plan.steps()), list(Sequence.load(path).steps()))

    def test_row_shape_values_and_target_validation_even_when_values_compare_equal(self):
        first = ({"A": 0}, {("c", 0): 0})
        for row in (None, [], "A", ({},), ({"A": 0}, {}, {}), ({"A": 0}, None), ({}, []),
                    {}, {"B": 0}, {"A": 0, "B": 0}, {"A": False}, {"A": 0.0}, {"A": -1}, {"A": 2**32},
                    ({"A": 0}, {"Y": True}), ({"A": 0}, {"Y": 2**32}), ({"A": 0}, {"Y": -1}),
                    ({"A": 0}, {("c", False): 0}), ({"A": 0}, {("c", 256): 0}), ({"A": 0}, {"": 0})):
            with self.subTest(row=row), self.assertRaises(ValueError):
                Sequence.from_rows([first, row])
        for rows, observe in (([], ["Y"]), ([{}, {}], []), ([{}, {}], "Y"),
                              ([{"A": False}, {"A": 0}], ["Y"]), ([{"长" * 43: 0}] * 2, ["Y"])):
            with self.subTest(rows=rows, observe=observe), self.assertRaises(ValueError):
                Sequence.from_rows(rows, observe=observe)

    def test_limits_count_unchanged_rows_but_only_changed_input_assignments(self):
        def stop_at_limit(rows):
            yield from rows
            self.fail("an invalid plan must not consume the next row")

        self.assertEqual(2048, Sequence.from_rows(({} for _ in range(2049)), observe=["Y"]).ticks)
        with self.assertRaises(ValueError):
            Sequence.from_rows(stop_at_limit([{}] * 2050), observe=["Y"])
        with self.assertRaisesRegex(ValueError, "8192"):
            Sequence.from_rows(stop_at_limit([({}, {str(i): 0 for i in range(128)})] + [{}] * 64))
        with self.assertRaisesRegex(ValueError, "128"):
            Sequence.from_rows([{}] * 2, observe=(str(i) for i in range(129)))
        inputs = [{str(i): value for i in range(128)} for value in range(34)]
        plan = Sequence.from_rows([inputs[0], *inputs[:-1]], observe=["Q"])
        self.assertEqual(32, len(plan.to_dict()["events"]))
        with self.assertRaisesRegex(ValueError, "4096"):
            Sequence.from_rows(stop_at_limit(inputs), observe=["Q"])

    def test_initial_row_does_not_invent_a_clock_edge(self):
        plan = Sequence.from_rows([(dict(D=6, Enable=1, Reset=0), {"Q": 6})])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "reg.circ"
            path.write_text(register(), encoding="utf-8")
            with Project.open(path) as doc:
                report = Sequence(plan.to_dict()).check(doc.main, actions=True)
        self.assertEqual(0, plan.ticks)
        self.assertEqual((0,), report.trace("Q"))
        self.assertEqual([], list(report.record.actions()))
        self.assertEqual(0, CircuitTest.from_failure(report).cases.ticks)
        self.assertEqual("passed", report.with_expected("Q", {0: 0}).status)

    def test_clock_precedes_changes_and_repeated_rows_still_advance_time(self):
        initial = dict(D=6, Enable=1, Reset=0)
        next_inputs = dict(initial, D=9)
        raw = ("c70_120", 0)
        plan = Sequence.from_rows([(initial, {"Q": 0}), (next_inputs, {"Q": 6}),
                                   next_inputs, (next_inputs, {"Q": 9})], observe=[raw])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "reg.circ"
            path.write_text(register(), encoding="utf-8")
            with Project.open(path) as doc:
                report = plan.check(doc.main, actions=True)
        self.assertEqual("passed", report.status)
        self.assertEqual([(1, 0), (1, 1), (2, 0), (3, 0)],
                         [(e.drive.tick, e.drive.index) for e in report.record.actions()])
        steps = report.by_step()
        self.assertEqual([0, 1, 2, 3], [s.sample.ticks for s in steps])
        self.assertEqual([0, 6, 6, 9], [s.read("Q") for s in steps])
        self.assertEqual([6, 9, 9, 9], [s.read(raw) for s in steps])
        self.assertEqual("00001001", steps[1].bits(raw))
        self.reject("NOT_FOUND", steps[1].check, raw)
        self.reject("NOT_FOUND", steps[2].check, "Q")

    def test_simultaneous_drive_and_offline_regrading_use_plan_positions(self):
        driver = ("driver", "Fast")
        plan = Sequence.from_rows([{"D": 0, "C": 0}, ({"C": 1, "D": 1}, {"Fast": 1, "Slow": 1}),
                                   ({"C": 1, "D": 1}, {driver: 1})])
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            record = plan.run(draft.main, engine="compatibility", actions=True)
        with patch.object(Pipe, "request", side_effect=AssertionError("no backend")):
            drive, = record.actions()
            self.assertEqual({"C": 1, "D": 1}, drive.drive.values)
            rows = record.by_step()
            self.assertIsInstance(rows, tuple)
            self.assertTrue(all(isinstance(r, StepResult) and r.checks == () for r in rows))
            self.assertEqual([0, 1, 2], [r.tick for r in rows])
            self.assertEqual([0, 0, 0], [r.sample.ticks for r in rows])
            self.assertEqual((1, 0, 1), (rows[1].read("Fast"), rows[1].read("Slow"), rows[1].read(driver)))
            self.reject("NOT_FOUND", rows[1].check, "Fast")
            with self.assertRaises(TypeError):
                rows[1].inputs["C"] = 0
            with self.assertRaises(FrozenInstanceError):
                rows[1].tick = 2
            report = record.check(plan)
            zero, edge, hold = report.by_step()
            self.assertEqual((), zero.checks)
            self.assertEqual(report.rows, edge.checks + hold.checks)
            self.assertIs(report.failed[0], edge.check("Slow"))
            self.assertIs(report.rows[-1], hold.check(driver))
            self.assertIs(edge.sample, hold.sample)
            self.assertIs(edge.sample, rows[1].sample)
            updated = report.with_expected("Slow", {1: 0, 2: 0})
            self.assertEqual("passed", updated.status)
            self.assertEqual(0, updated.by_step()[2].check("Slow").expected)
            self.assertEqual(1, edge.check("Slow").expected)
            self.reject("NOT_FOUND", hold.check, "Slow")

    def test_subset_and_prefix_include_only_current_targets_and_steps(self):
        driver = ("driver", "Y")
        plan = Sequence.from_steps(inputs={"A": 0}, at_zero={"A": 1}, steps=[(), {"A": 0}],
                                   expected={"Y": {0: 1}})
        with Project.new() as doc, doc.edit() as draft:
            c = draft.main
            c.connect(c.input("A", (60, 100)), c.output("Y", (250, 100)))
            record = plan.with_observed(driver).run(c)
        zero, hold = record.check(plan.prefix(1)).by_step()
        self.assertEqual([{"A": 1}, {"A": 1}, {"A": 0}], [s.inputs for s in record.by_step()])
        self.assertEqual({"A": 1}, zero.inputs)
        self.assertEqual(1, zero.check("Y").value)
        self.assertEqual(1, hold.read("Y"))
        self.assertEqual(1, record.by_step()[1].read(driver))
        for method in (hold.read, hold.bits, hold.check):
            self.reject("NOT_FOUND", method, driver)

    def test_unreached_unknown_and_unobserved_are_distinct(self):
        with Project.new() as doc, doc.edit() as draft:
            c = draft.main
            c.input("A", (40, 80))
            raw = c.output("Y", (210, 80)).component.id, 0
            plan = Sequence.from_rows([({"A": 1}, {raw: 0}), {"A": 0}, ({"A": 1}, {raw: 1})])
            report = plan.check(c)
            missing = plan.with_observed("Missing").check(c)
        first = report.by_step()[0]
        self.assertEqual("failed", first.check(raw).status)
        self.assertEqual("x", first.bits(raw))
        self.reject("UNKNOWN", first.read, raw)
        self.reject("NOT_FOUND", first.bits, "Y")
        steps = missing.by_step()
        self.assertEqual([{"A": 1}, {"A": 0}, {"A": 1}], [s.inputs for s in steps])
        self.assertTrue(all(s.sample is None for s in steps))
        self.assertEqual((), steps[1].checks)
        self.assertIs(missing.unavailable[1], steps[2].check(raw))
        self.assertEqual("unreached", steps[2].check(raw).status)
        self.reject("NOT_FOUND", steps[0].check, "Missing")
        self.reject("NOT_FOUND", steps[0].bits, "Other")
        self.reject("UNAVAILABLE", steps[0].bits, "Missing")
        self.reject("UNAVAILABLE", steps[1].read, raw)
