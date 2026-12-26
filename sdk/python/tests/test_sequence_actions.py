"""Step-end checks, input-only references and actual action boundaries."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_sequence import register
from test_sequence_steps import capture, parallel_registers
from vibelogisim import Project, SDKError, Sequence
from vibelogisim._transport import Pipe


class SequenceActions(unittest.TestCase):
    def test_reference_sees_inputs_only_and_is_materialized_once(self):
        plan = Sequence.from_steps(inputs={"D": 0, "C": 1}, at_zero={"C": 0},
                                   steps=[({"D": 7}, {"C": 1}), (), ({"C": 0}, {"D": 5})],
                                   expected={"Q": {0: 3, 1: 4}, "Aux": {2: 5}})
        seen = []

        def reference(steps):
            saved = 0
            for step in steps:
                self.assertFalse(step.expected)
                seen.append(step.tick)
                for change in step.actions():
                    if change.rising("C"):
                        saved = change.before["D"]
                yield {} if not step.tick else {"Q": saved, ("driver", "Q"): saved}

        case = plan.with_reference(reference)
        self.assertEqual([{"Q": 3}, {"Q": 4}, {"Aux": 5}, {}], [s.expected for s in plan.steps()])
        self.assertEqual(["Q", "Aux", "Q"], [w.get("pin", w.get("driver")) for w in case.to_dict()["watches"]])
        self.assertEqual([{}, *[{"Q": 7, ("driver", "Q"): 7}] * 3], [s.expected for s in case.steps()])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "case.json"
            case.save(path)
            self.assertEqual(case.to_dict(), Sequence.load(path).to_dict())
        self.assertEqual([0, 1, 2, 3], seen)
        actions = list(plan.actions())
        self.assertEqual(actions, [a for s in case.steps() for a in s.actions()])
        self.assertEqual([(0, 1), (1, 1), (1, 2), (3, 1), (3, 2)], [(a.tick, a.index) for a in actions])
        self.assertTrue(actions[0].falling("C"))
        for view in (actions[1].before, actions[1].after, actions[1].values):
            with self.assertRaises(TypeError):
                view["D"] = 2

    def test_reference_rejects_partial_or_invalid_results(self):
        case = capture({"C": 1})
        for rows in ([{}], [{}, {}, {}], [{}, None], [{}, {"Fast": -1}],
                     [{}, {"Fast": True}], [{}, {"Fast": 2**32}], [{}, {("", 1): 0}]):
            with self.subTest(rows=rows), self.assertRaises(ValueError):
                case.with_reference(lambda steps: rows)

    def test_capture_before_immediate_clear_survives_close(self):
        case = Sequence.from_steps(inputs={"D": 6, "C": 1, "Enable": 1, "Reset": 0}, at_zero={"C": 0},
                                   steps=[({"C": 1}, {"D": 9}, {"Reset": 1}), ()],
                                   expected={"Q": {1: 6}}, observe=[("driver", "Q")])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "reg.circ"
            path.write_text(register(external=True))
            for engine in ("rust", "compatibility"):
                with self.subTest(engine=engine), Project.open(path) as doc:
                    report = case.check(doc.main, actions=True, engine=engine)
                    plain = case.run(doc.main, engine=engine)
                with patch.object(Pipe, "request", side_effect=AssertionError("no backend")):
                    self.assertEqual("failed", report.status)
                    record = report.record
                    self.assertEqual(plain.samples, record.samples)
                    self.assertEqual((0, 0, 0), record.trace("Q"))
                    with self.assertRaises(SDKError) as error:
                        list(plain.actions())
                    self.assertEqual("NOT_RECORDED", error.exception.code)
                    zero, edge, data, clear = record.actions()
                    self.assertEqual(list(case.actions()), [e.drive for e in record.actions()])
                    self.assertIs(zero.after.sample, record.samples[0])
                    self.assertIs(edge.before, zero.after)
                    self.assertEqual((0, 6, 6, 0), tuple(e.after["Q"] for e in record.actions()))
                    self.assertEqual(6, edge.after["driver", "Q"])
                    self.assertEqual(9, data.drive.after["D"])
                    self.assertIs(clear.after.sample, record.samples[1])
                    self.assertIs(record.samples[1], record.samples[2])
                    self.assertEqual({record.samples[0].source.run},
                                     {e.after.sample.source.run for e in record.actions()})
                    again = record.check(case.prefix(1).with_expected("Q", {1: 0}))
                    self.assertIs(record, again.record)
                    self.assertEqual("passed", again.status)

    def test_native_tick_is_separate_from_its_external_writes(self):
        raw = ("c230_120", 0)
        plan = Sequence.from_steps(inputs={"D": 6, "Enable": 1, "Reset": 0},
                                   steps=[{"D": 9}, (), {"D": 1, "Reset": 1}], observe=[raw])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "reg.circ"
            path.write_text(register())
            for engine in ("rust", "compatibility"):
                with self.subTest(engine=engine), Project.open(path) as doc:
                    actual = plan.run(doc.main, engine=engine, actions=True)
                    self.assertTrue(actual.clocked)
                    events = list(actual.actions())
                    self.assertEqual(list(plan.actions()), [e.drive for e in events if e.drive.values is not None])
                    self.assertEqual([(1, 0), (1, 1), (2, 0), (3, 0), (3, 1)],
                                     [(e.drive.tick, e.drive.index) for e in events])
                    self.assertIsNone(events[0].drive.values)
                    self.assertEqual([1, 1, 2, 3, 3], [e.after.sample.ticks for e in events])
                    self.assertEqual(actual.trace(raw)[1:], tuple(events[i].after[raw] for i in (1, 2, 4)))

    def test_simultaneous_assignment_has_no_artificial_intermediate_state(self):
        with Project.new() as doc, doc.edit() as draft:
            parallel_registers(draft.main)
            for values in ({"C": 1, "D": 1}, {"D": 1, "C": 1}):
                actual = capture(values).run(draft.main, engine="compatibility", actions=True)
                edge, = actual.actions()
                self.assertEqual((0, 1), (edge.drive.before["D"], edge.drive.after["D"]))
                self.assertEqual((1, 0), (edge.after["Fast"], edge.after["Slow"]))

    def test_empty_record_unobserved_and_unknown_are_distinct(self):
        with Project.new() as doc, doc.edit() as draft:
            draft.main.input("D", (30, 80))
            draft.main.output("Q", (160, 80))
            plan = Sequence.from_steps(inputs={"D": 0}, steps=[()], observe=["Q"])
            self.assertEqual([], list(plan.run(draft.main, actions=True).actions()))
            event, = plan.append({"D": 0}).run(draft.main, actions=True).actions()
        self.assertEqual("x", event.after.bits("Q"))
        for key, code in [("Q", "UNKNOWN"), ("Other", "NOT_FOUND")]:
            with self.assertRaises(SDKError) as error:
                event.after[key]
            self.assertEqual(code, error.exception.code)

    def test_zero_cut_keeps_sparse_checks_and_warms_up_the_whole_model(self):
        source = Sequence.from_steps(inputs={"D": 6, "C": 0},
                                     at_zero=({"C": 1}, {"D": 9}),
                                     steps=[{"C": 0}, {"C": 1}],
                                     expected={"Q": {2: 9}, "Aux": {0: 1, 1: 2}})

        def model(steps):
            q = 0
            for step in steps:
                self.assertFalse(step.expected)
                for d in step.actions():
                    if d.rising("C"):
                        q = d.before["D"]
                yield {"Q": q, "Aux": 0}

        steps = [(), {"C": 0}, ({"D": 7}, {"C": 1})]
        new = source.replace_after(0, steps=steps, reference=model)
        self.assertEqual([{"Aux": 1}, {"Q": 6, "Aux": 0}, {"Q": 6, "Aux": 0}, {"Q": 7, "Aux": 0}],
                         [s.expected for s in new.steps()])
        self.assertEqual(next(source.steps()), next(new.steps()))
        self.assertEqual([{"Aux": 1}, {"Aux": 2}, {"Q": 9}], [s.expected for s in source.steps()])
        with self.assertRaises(ValueError):
            source.replace_after(3, steps=steps)
        self.assertEqual([next(source.steps())], list(source.prefix(0).steps()))
        with self.assertRaises(ValueError):
            source.prefix(-1)
        with self.assertRaises(ValueError):
            source.replace_after(0, steps=[{"C": 0}], reference=lambda steps: [{}])

    def test_over_budget_reference_stops_at_first_impossible_row(self):
        case = Sequence.from_steps(inputs={}, steps=[()] * 2047, observe=["A"])

        def oversized(steps):
            yield dict(A=0, B=0, C=0, D=0, E=0)
            self.fail("the very first row exceeded the sampling budget")

        with self.assertRaises(ValueError):
            case.with_reference(oversized)

    def test_explicit_named_pin_needs_no_graph_but_defaults_and_drivers_do(self):
        base = register(external=True)
        explicit = base.replace('<a name="tristate"', '<a name="output" val="false"/><a name="tristate"')
        query = Sequence.from_steps(inputs=dict(D=6, C=0, Enable=1, Reset=0),
                                    steps=[{"C": 1}], expected={"Q": {1: 6}})
        with TemporaryDirectory() as folder:
            path = Path(folder) / "reg.circ"
            for text, graph in [(explicit, False), (base, True)]:
                path.write_text(text)
                with Project.open(path) as doc:
                    with patch.object(doc, "_request", wraps=doc._request) as calls:
                        result = query.check(doc.main, actions=True)
                        self.assertEqual("passed", result.status)
                        self.assertEqual(graph, any(c.args[0] == "observe" for c in calls.call_args_list))
                        self.assertEqual("WIDTH", query.with_initial(D=256).check(doc.main).error)
                        self.assertEqual("WIDTH", query.with_expected("Q", {1: 256}).check(doc.main).error)
                        self.assertEqual("NOT_OUTPUT", query.with_observed("C").check(doc.main).error)
                        added = query.with_observed(("driver", "Q")).run(doc.main)
                        self.assertTrue(any(c.args[0] == "observe" for c in calls.call_args_list))
                        self.assertEqual(added.trace(("driver", "Q")), result.trace("Q"))
