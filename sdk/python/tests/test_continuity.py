"""Equal samples can hide different state. Equal scores can hide regressions."""
from dataclasses import replace
from itertools import product
import json
import unittest

from vibelogisim import Failure, Project, SDKError, Vectors


def mask_register(c):
    data = c.input("D", (70, 100))
    clk = c.input("CLK", (70, 150))
    reveal = c.input("Reveal", (270, 140))
    out = c.output("Y", (480, 120))
    reg = c.place("Register", (230, 100), library="#Memory",
                  width="1", trigger="rising", Select="low")
    gate = c.place("AND Gate", (380, 120), library="#Gates", inputs="2")
    c.connect(data, reg["d"])
    c.connect(clk, reg["clock"], via=((210, 150),))
    c.connect(reg.out, gate.inputs[0])
    c.connect(reveal, gate.inputs[1])
    c.connect(gate.out, out)


def gate(c, width=1):
    a = c.input("A", (70, 100), width=width)
    c.input("B", (70, 180))
    y = c.output("Y", (260, 100), width=width)
    c.connect(a, y)


def cases():
    return [{"inputs": {"A": a, "B": b}, "expected": {"Y": a & b}}
            for a, b in product((0, 1), repeat=2)]


class ContinuityTests(unittest.TestCase):
    def assert_code(self, code, fn, *args, **kwargs):
        with self.assertRaises(SDKError) as error:
            fn(*args, **kwargs)
        self.assertEqual(code, error.exception.code)

    def test_hidden_register_and_old_prefix(self):
        with Project.new() as p, p.edit() as draft:
            mask_register(draft.main)
            with draft.simulate() as sim:
                zero = sim.set(D=0, CLK=0, Reveal=0)
                sim.set(D=1)
                sim.set(CLK=1)
                one = sim.set(D=0, CLK=0)
                self.assertEqual(zero, one)
                self.assertEqual(0, one.ticks)
                self.assert_code("REPLAY_LIMIT", one.fork, draft, limit=0, max_batches=3)
                with one.fork(draft, limit=0, max_batches=4) as alt:
                    self.assertNotEqual(one.source.run, alt.sample.source.run)
                    self.assertEqual(1, alt.set(Reveal=1).read("Y"))
                    self.assertIs(one, sim.sample)
                sim.reset()
            with zero.fork(draft, limit=0) as old:
                self.assertEqual(0, old.set(Reveal=1).read("Y"))
            with one.fork(draft, limit=0) as old:
                self.assertEqual(1, old.set(Reveal=1).read("Y"))
            self.assert_code("REFERENCE", one.fork, p, limit=0)
            draft.main.pin("D").update(label="Data")
            self.assert_code("STALE_REVISION", one.fork, draft, limit=0)

    def test_fork_checks_complete_observation_clock_budget_and_actual_bits(self):
        with Project.new() as p, p.edit() as draft:
            k = draft.main.place("Clock", (80, 90), library="#Wiring")
            d = draft.main.input("D", (80, 150))
            with draft.simulate(observe={"clk": k.out, "D": d}) as s:
                s.tick(3)
                s.set(D=1)
                hit = s.tick(8)
            self.assert_code("REPLAY_LIMIT", hit.fork, draft, limit=10)
            self.assert_code("REPLAY_MISMATCH", replace(hit, signals={"clk": "1"}).fork, draft, limit=11)
            partial = replace(hit, source=replace(hit.source, _last=None))
            self.assert_code("REPLAY_MISMATCH", partial.fork, draft, limit=11)
            wrong = replace(hit, signals={"clk": "1", "D": "0"})
            self.assert_code("REPLAY_MISMATCH", wrong.fork, draft, limit=11)
            with hit.fork(draft, limit=11) as tail:
                self.assertEqual(hit, tail.sample)
                self.assertEqual(0, tail.tick().read("clk"))
            self.assert_code("REFERENCE", replace(hit, source=None).fork, draft, limit=11)

    def test_fixed_input_replay_cannot_continue_a_temporary_program(self):
        with Project.new() as p, p.edit() as d:
            gate(d.main)
            with d.simulate() as s:
                initial = s.sample
                s.respond(lambda e: {"A": 1}, drives="A")
                with initial.fork(d, limit=0) as early:
                    self.assertEqual(1, early.set(A=1).read("Y"))
                self.assert_code("EXTERNAL_STATE", s.sample.fork, d, limit=0)
                sample = s.set(B=1)
                self.assert_code("EXTERNAL_STATE", sample.fork, d, limit=0)
                report = Failure.from_json(sample.failure("Y", expected=0).to_json())
                self.assert_code("REPLAY_LIMIT", report.replay, d, limit=0, max_batches=1)
                again = report.replay(d, limit=0, max_batches=2)
                self.assertEqual(sample, again)
                self.assert_code("EXTERNAL_STATE", again.fork, d, limit=0)

    def test_different_failures_despite_equal_scores(self):
        with Project.new() as p, p.edit() as d:
            gate(d.main)
            p.apply(d)
            rows = cases()
            original = Vectors(rows)
            before = original.check(p.main)
            with p.edit() as candidate:
                c = candidate.main
                c.replace_input(c.pin("Y")[0], c.pin("B").out)
                for row in rows:
                    row["inputs"] = dict(reversed(row["inputs"].items()))
                after = Vectors(rows[::-1]).check(c)
                bad = after.failed[0]
                self.assertEqual({"Y": "1"}, bad.actual)
                failure = bad.sample.failure("Y", bad.expected["Y"])
                self.assertEqual("1", failure.replay(candidate, limit=0).bits("Y"))
            self.assertEqual((3, 3, 4), (before.passed, after.passed, before.total))
            changes = before.compare(after)
            self.assertEqual([{"A": 1, "B": 0}], [r.inputs for r in changes.fixed])
            self.assertEqual([{"A": 0, "B": 1}], [r.inputs for r in changes.regressed])
            self.assertEqual(2, len(changes.kept))
            self.assertFalse(changes.incomparable)
            self.assertEqual(1, len(before.compare(before).still_failed))
            json.dumps(changes.to_dict())
            json.dumps(before.to_dict())
            rows[0]["expected"]["Y"] = 1
            self.assertEqual(3, original.check(p.main).passed)

    def test_changed_assumptions_are_not_regressions(self):
        with Project.new() as p, p.edit() as d, p.edit() as wide:
            gate(d.main)
            gate(wide.main, width=2)
            spec = Vectors(cases())
            report = spec.check(d.main, engine="compatibility")
            wider = spec.check(wide.main, engine="compatibility")
            self.assertEqual(["WIDTH"] * 4, [x.reason for x in report.compare(wider).incomparable])
            for field, reason in [("dependencies", "LIBRARIES"), ("engine", "ENGINE")]:
                changed = replace(report, **{field: "other"})
                self.assertEqual([reason] * 4, [x.reason for x in report.compare(changed).incomparable])
            subset = cases()
            subset.pop()
            subset[1]["expected"]["Y"] = 1
            partial = Vectors(subset).check(d.main, engine="compatibility")
            delta = report.compare(partial)
            self.assertEqual(["EXPECTATION", "REMOVED"], [x.reason for x in delta.incomparable])
            self.assertEqual(["EXPECTATION", "ADDED"],
                             [x.reason for x in partial.compare(report).incomparable])
            self.assertFalse(delta.regressed)
            d.main.pin("Y").update(label="Z")
            missing = spec.check(d.main)
            self.assertEqual(4, len(missing.unavailable))
            self.assertEqual(4, len(report.compare(missing).incomparable))

    def test_vectors_preserve_unknown_and_reject_duplicate_inputs(self):
        rows = cases()
        other = {"inputs": {"B": 0, "A": 0}, "expected": {"Y": 1}}
        for invalid in [[], rows + [other], [{"inputs": {}, "expected": {}}],
                        [{"inputs": {}, "expected": {"Y": -1}}],
                        rows + [{"inputs": {"A": 0}, "expected": {"Y": 0}}]]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                Vectors(invalid)
        with Project.new() as p, p.edit() as d:
            d.main.output("Y", (160, 120))
            report = Vectors([{"inputs": {}, "expected": {"Y": 0}}]).check(d.main)
            self.assertEqual(0, report.passed)
            self.assertEqual({"Y": "x"}, report.failed[0].actual)


if __name__ == "__main__":
    unittest.main()
