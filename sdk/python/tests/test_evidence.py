"""A counterexample must survive a stopped experiment and a new Python caller."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import Failure, Project, SDKError, WaitTimeout


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "文件 β.circ"
        self.write()

    def write(self, extra="", library=""):
        self.path.write_text(f'''<project source="2.15.0.2" version="1.0">
            <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>{library}
            <main name="main"/><circuit name="main">{extra}</circuit></project>''',
                             encoding="utf-8")

    def assert_error(self, code, fn, *args, **kwargs):
        with self.assertRaises(SDKError) as exc:
            fn(*args, **kwargs)
        self.assertEqual(exc.exception.code, code)

    def test_nested_target_and_replay_after_close(self):
        with Project.open(self.path) as p, p.edit() as d:
            cell = d.add_circuit("Cell")
            data = cell.input("D", (70, 100), width=4)
            clock = cell.input("Clock", (70, 160))
            q = cell.output("Q", (350, 100), width=4)
            r = cell.place("Register", (230, 100), library="#Memory",
                           width="4", trigger="falling", Select="low")
            cell.connect(data, r["d"])
            cell.connect(r.out, q)
            cell.connect(clock, r["clock"])
            top = d.main
            clock = top.input("Clock", (70, 50))
            for i, y in ((16, 100), (17, 220)):
                di = top.input(f"D{i}", (70, y), width=4)
                unit = top.place(cell, (300, y), label=f"R{i}")
                top.connect(di, unit["D"])
                top.connect(clock, unit["Clock"])
            p.apply(d)
            p.save()

        with Project.open(self.path) as p:
            a, b = p.main.find("Cell")
            with p.simulate(observe={"Q": b.inside.one("Register").out,
                                     "unrelated": a.inside.one("Register").out}) as run:
                before = run.set(D16=1, D17=6, Clock=0)
                rise = run.set(Clock=1)
                with self.assertRaises(SDKError):
                    run.set(Clock=0, D17=16)
                self.assertEqual(run.sample.source.batch, 2)
                fall = run.set(Clock=0)
                self.assertEqual(6, fall.read("Q"))
                reset = run.reset()
                self.assertEqual((1, 0, ()), (reset.source.epoch, reset.source.batch,
                                             reset.source.batches))
                self.assertEqual(rise, reset)
                self.assertEqual(before, rise)
                self.assertEqual(0, rise.ticks)
                self.assertEqual(1, before.source.batch)
                self.assertEqual(2, rise.source.batch)
                self.assertEqual((b.id,), rise.source.observe["Q"].path)
                self.assertEqual(run.revision, rise.source.revision)
                self.assertEqual(run.engine, rise.source.engine)
                self.assertEqual(rise.source.run, reset.source.run)
                self.assertEqual(rise.source.batches, ((0, {"D16": 1, "D17": 6, "Clock": 0}),
                                                        (0, {"Clock": 1})))
                with self.assertRaises(TypeError):
                    rise.source.batches[0][1]["Clock"] = 1
                with self.assertRaises(TypeError):
                    rise.source.observe["Q"] = None
                self.assertEqual(rise.port(p, "Q").component.kind, "Register")
                with self.assertRaises(ValueError):
                    rise.failure("Q", 0)
                with self.assertRaises(ValueError):
                    rise.failure("Q", 16)
            text = rise.failure("Q", expected=6).to_json()
            latched = fall.failure("Q", expected=0)
            self.assertNotIn(self.path.name, text)
            self.assertNotIn(str(self.path.parent), text)
            self.assertNotIn("unrelated", text)
        report = Failure.from_json(text)
        self.assertEqual((6, "0000"), (report.expected, report.actual))
        with Project.open(self.path) as p:
            target = report.port(p)
            self.assertEqual("Cell", target.circuit.name)
            self.assertEqual(b.id, report.source.observe["Q"].path[0])
            self.assertEqual("R17", p.main.component(report.source.observe["Q"].path[0]).label)
            self.assertEqual(4, target.width)
            check = report.replay(p, limit=0)
            self.assertEqual("0000", check.bits("Q"))
            self.assertNotEqual(check.source.run, report.source.run)
            self.assertEqual(2, check.source.batch)
            again = Failure.from_json(latched.to_json()).replay(p, limit=0)
            self.assertEqual(6, again.read("Q"))
            self.assertEqual(fall.source.batches, again.source.batches)
            self.assertFalse(p.dirty)

    def test_replay_preserves_interleaving_after_reset(self):
        self.write('<comp lib="0" name="Clock" loc="(100,60)"/>')
        with Project.open(self.path) as p, p.edit() as draft:
            pin = draft.main.input("Data", (100, 100))
            with draft.simulate(drives={"d": pin}, observe={"sample": pin}) as run:
                with self.assertRaises(TypeError):
                    run.set({1: 2})
                run.set(d=1)
                run.tick(1)
                run.reset()
                run.tick(3)
                run.set(d=0)
                run.tick(4)
                run.set(d=1)
                stop = run.tick(5)
            self.assertEqual((1, 2), (stop.source.epoch, stop.source.batch))
            report = Failure.from_json(stop.failure("sample", 0).to_json())
            self.assertEqual(((3, {"d": 0}), (7, {"d": 1})), report.source.batches)
            # Desktop and file transports can have different per-request budgets.
            draft._pipe.max_ticks = 2
            with patch.object(draft._pipe, "request", wraps=draft._pipe.request) as send:
                replay = report.replay(draft, limit=12)
            self.assertEqual([2, 1, 2, 2, 2, 2, 1],
                             [c.kwargs["count"] for c in send.call_args_list if c.args[0] == "tick"])
            self.assertEqual(stop, replay)
            self.assertEqual(stop.source.batches, replay.source.batches)
            self.assertEqual(0, replay.source.epoch)

    def test_clock_budget_failed_wait_and_identity(self):
        self.write('<comp lib="0" name="Clock" loc="(100,60)"/>')
        with Project.open(self.path) as p:
            with p.simulate(observe={"clk": p.main.one("Clock")[0]}) as run:
                first = run.sample
                with self.assertRaises(WaitTimeout):
                    run.until("clk", 1, limit=0)
                self.assertEqual(first, run.sample)
                run.tick(8)
                report = run.until_change("clk", limit=2).failure("clk", 0)
                self.assertEqual(9, report.ticks)
                self.assert_error("REPLAY_LIMIT", report.replay, p, limit=8)
                self.assertEqual(1, report.replay(p, limit=9).read("clk"))
                self.assertEqual(9, run.ticks)
                self.assertEqual(first.source.batches, ())
                self.assertEqual(report.source.batches, ())
            original = self.path.read_bytes()
            copy = self.path.with_name("other.circ")
            copy.write_bytes(original)
            with Project.open(copy) as other:
                self.assertEqual(other.revision, report.source.revision)
                self.assert_error("REFERENCE", report.port, other)
                self.assert_error("REFERENCE", report.replay, other, limit=9)
            with p.edit() as d:
                self.assert_error("REFERENCE", report.port, d)
                d.main.one("Clock").update(label="renamed")
                p.apply(d)
            self.assert_error("STALE_REVISION", report.port, p)
            self.assert_error("STALE_REVISION", report.replay, p, limit=9)
            self.assertEqual(original, self.path.read_bytes())

    def test_dependency_changed_without_changing_the_main_file(self):
        lib = self.path.with_name("lib.circ")
        self.path.rename(lib)
        self.write('<comp lib="0" name="Clock" loc="(100,60)"/>',
                   '<lib name="7" desc="file#lib.circ"/>')
        with Project.open(self.path, trust_libraries=True) as p:
            with p.simulate(observe={"clk": p.main.one("Clock")[0]}) as run:
                report = run.sample.failure("clk", 1)
        lib.write_bytes(lib.read_bytes() + b" ")
        with Project.open(self.path, trust_libraries=True) as p:
            self.assertEqual(p.revision, report.source.revision)
            self.assert_error("LIBRARIES", report.port, p)
            self.assert_error("LIBRARIES", report.replay, p, limit=0)

    def test_preserve_unknown_and_reject_invalid_records(self):
        with Project.new() as p, p.edit() as d, p.edit() as sibling:
            a = d.main.input("A", (100, 30))
            y = d.main.output("Y", (100, 80))
            with d.simulate(observe={"out": y}, drives={"data": a}) as run:
                record = run.set(data=1).failure("out", 0)
            self.assertEqual("x", record.actual)
            self.assertEqual("x", record.replay(d, limit=0).bits("out"))
            self.assert_error("REFERENCE", record.port, sibling)
            obj = json.loads(record.to_json())
            for invalid in ({"engine": "wrong"}, {"port": -1}, {"actual": "0"}, {"path": [""]},
                            {"batches": [[0, {"missing": 0}]]}, {"batches": [[3, {}]]},
                            {"ticks": 4, "batches": [[3, {}], [2, {}]]}):
                with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                    Failure.from_json(json.dumps(obj | invalid))
            changed = Failure.from_json(json.dumps(obj | {"actual": "1"}))
            self.assert_error("REPLAY_MISMATCH", changed.replay, d, limit=0)
            d.main.pin("Y").update(label="Z")
            self.assert_error("STALE_REVISION", record.port, d)
