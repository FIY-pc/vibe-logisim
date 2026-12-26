"""The selected readings and their causes travel together, independently of grading."""
from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import Capture, Project, SDKError, Sequence, Vectors
from vibelogisim._transport import Pipe


REGISTER = Path(__file__).parents[1] / "examples/register.circ"
INITIAL = {"D": 0, "Enable": 1, "Reset": 0}


class Captures(unittest.TestCase):
    def check_error(self, code, call, *args, **kwargs):
        with self.assertRaises(SDKError) as err:
            call(*args, **kwargs)
        self.assertEqual(err.exception.code, code)

    def test_selection_replays_once_and_checks_the_middle(self):
        with Project.open(REGISTER) as doc, doc.simulate(initial=INITIAL) as sim:
            sim.set(D=9)
            a = sim.tick()
            b = sim.set(Reset=1)
            c = sim.set(Reset=0)
            sim.tick(3)
            sim.set(D=2)
        with patch.object(Pipe, "request", side_effect=AssertionError("offline")):
            capture = Capture(iter([c, a, b, a]))
            data = capture.to_dict()
            self.assertEqual(len(data["runs"][0]["batches"]), 3)
            copy = Capture.from_dict(data)
            data["runs"][0]["initial"]["D"] = 3
            data["samples"][0][3]["Q"] = "1000"
            self.assertEqual(copy.to_dict(), capture.to_dict())
            self.assertEqual([s.read("Q") for s in copy.samples], [0, 9, 0, 9])
            self.assertEqual([s.source.batch for s in copy.samples], [3, 1, 2, 1])
            self.assertEqual([s.ticks for s in copy.samples], [1]*4)
            with self.assertRaises(TypeError):
                copy.samples[0].signals["Q"] = "1111"
            with self.assertRaises(TypeError):
                copy.samples[0].source.batches[1][1]["Reset"] = 0
        with Project.open(REGISTER) as doc:
            with patch.object(doc._pipe, "request", wraps=doc._pipe.request) as calls:
                again = copy.replay(doc, limit=1, max_batches=3)
            ops = [c.args[0] for c in calls.call_args_list]
            self.assertEqual([ops.count(k) for k in ("start", "tick", "set", "stop")], [1, 1, 3, 1])
            self.assertNotIn("observe", ops)
            self.assertEqual(copy.samples[0].port(doc, "Q").component.label, "Q")
            self.assertEqual(again.samples, copy.samples)
            self.assertNotEqual(again.samples[0].source.run, a.source.run)
            bad = capture.to_dict()
            bad["samples"][2][3]["Q"] = "0001"
            with patch.object(doc._pipe, "request", wraps=doc._pipe.request) as calls:
                self.check_error("REPLAY_MISMATCH", Capture.from_dict(bad).replay, doc, limit=1)
            self.assertEqual(calls.call_args_list[-1].args[0], "stop")
            with copy.samples[1].fork(doc, limit=1, max_batches=1) as fork:
                self.assertEqual(fork.read("Q"), 9)

    def test_groups_and_combined_limits(self):
        with Project.open(REGISTER) as doc:
            with doc.simulate(initial=INITIAL) as sim:
                sim.set(D=5)
                a = sim.tick()
                sim.reset()
                sim.set(D=7)
                b = sim.tick()
            with doc.simulate(initial=INITIAL) as sim:
                sim.set(D=8)
                c = sim.tick()
            capture = Capture.from_json(Capture([a, c, b, a]).to_json())
            self.assertEqual(len(capture.to_dict()["runs"]), 3)
            with patch.object(doc._pipe, "request", side_effect=AssertionError("unexpected start")):
                self.check_error("REPLAY_LIMIT", capture.replay, doc, limit=2)
                self.check_error("REPLAY_LIMIT", capture.replay, doc, limit=3, max_batches=2)
            again = capture.replay(doc, limit=3, max_batches=3)
            self.assertEqual([s.read("Q") for s in again.samples], [5, 8, 7, 5])
            self.assertEqual(len({s.source.run for s in again.samples}), 3)

    def test_subset_and_nested_port(self):
        with Project.new() as doc, doc.edit() as d:
            cell = d.add_circuit("Cell")
            a = cell.input("A", (40, 80))
            y = cell.output("Y", (210, 80))
            cell.connect(a, y)
            pin = d.main.input("X", (40, 100))
            block = d.main.place(cell, (230, 100))
            d.main.connect(pin, block["A"])
            with d.simulate(observe={"读数": block.inside.pin("Y"), "private": pin}) as sim:
                sample = sim.set(X=1)
            self.check_error("NOT_FOUND", Capture, [sample], signals=["absent"])
            saved = Capture([sample], signals=["读数"])
            self.assertNotIn("private", saved.to_json())
            point = Capture.from_json(saved.to_json()).samples[0]
            self.assertEqual(point.source.observe["读数"].path, (block.id,))
            self.assertEqual(point.port(d, "读数").component.label, "Y")
            self.assertEqual(saved.replay(d, limit=0).samples[0].read("读数"), 1)
            d.main.input("new", (40, 320))
            self.check_error("STALE_REVISION", saved.replay, d, limit=0)
            self.check_error("STALE_REVISION", point.port, d, "读数")

    def test_responders_before_and_after(self):
        with Project.open(REGISTER) as doc:
            with doc.simulate(initial=INITIAL) as sim:
                a = sim.set(D=9)
                sim.respond(lambda e: {"Reset": 1}, drives="Reset")
                b = sim.sample
                events = []
                sim.watch(events.append)
                c = sim.tick()
            item = Capture.from_json(Capture([a, b, events[0].after, c]).to_json())
            again = item.replay(doc, limit=1, max_batches=2)
            self.assertEqual([s.read("Q") for s in again.samples], [0, 0, 9, 0])
            self.assertEqual([s.source.responders for s in again.samples], [(), ("Reset",), ("Reset",), ("Reset",)])
            self.check_error("EXTERNAL_STATE", again.samples[1].fork, doc, limit=1)

    def test_unresolved_and_plan_readings_round_trip(self):
        with Project.new() as p, p.edit() as d:
            d.main.input("A", (30, 80))
            d.main.output("Y", (190, 80))
            plan = Sequence.from_rows([{"A": 1}, {"A": 1}, {"A": 0}], observe=["Y"])
            data = plan.run(d.main)
            capture = Capture.from_dict(Capture(data.samples).to_dict())
            again = capture.replay(d, limit=0)
            self.assertEqual(len(again.samples), 3)
            self.assertEqual(again.samples, data.samples)
            self.assertEqual(list(again.samples[0].signals.values()), ["x"])
        with Project.open(REGISTER) as doc:
            report = Vectors([{"inputs": INITIAL, "expected": {"Q": 1}}]).check(doc.main)
            capture = Capture(r.sample for r in report.rows)
            self.assertEqual(capture.replay(doc, limit=0).samples, capture.samples)

    def test_invalid_data_and_file_identity(self):
        with Project.open(REGISTER) as p, p.simulate(initial=INITIAL) as sim:
            a = sim.set(D=9)
            b = sim.tick()
            c = sim.set(Reset=1)
        original = Capture([a, b, c])
        with TemporaryDirectory() as folder:
            path = Path(folder) / "record.json"
            original.save(path)
            with self.assertRaises(FileExistsError):
                original.save(path)
            original.save(path, overwrite=True)
            self.assertEqual(Capture.load(path).to_dict(), original.to_dict())
            duplicate = Path(folder) / "copy.circ"
            duplicate.write_bytes(REGISTER.read_bytes())
            with Project.open(duplicate) as doc:
                self.check_error("REFERENCE", original.replay, doc, limit=1)
        with self.assertRaises(ValueError):
            Capture.from_json('{"kind":"capture",' + original.to_json()[1:])
        for change in (
            lambda d: d.update(version=True),
            lambda d: d.update(samples=[]),
            lambda d: d["runs"].append(deepcopy(d["runs"][0])),
            lambda d: d["samples"].pop(),
            lambda d: d["samples"][0].__setitem__(1, 2),
            lambda d: d["samples"][0].__setitem__(2, -1),
            lambda d: d["samples"][0].__setitem__(3, {"Q": "zzz"}),
            lambda d: d["samples"][1].__setitem__(3, {"other": "0"}),
            lambda d: d["samples"][0].append(["unused"]),
            lambda d: d["samples"].append([0, 1, 1, {"Q": "1111"}]),
            lambda d: d["runs"][0]["batches"][1][1].update(X=1),
            lambda d: d["runs"][0]["initial"].update(D=True),
        ):
            data = original.to_dict()
            change(data)
            with self.assertRaises(ValueError):
                Capture.from_dict(data)
        other = original.to_dict()
        other["runs"][0]["batches"][0][1]["D"] = 2
        with self.assertRaises(ValueError):
            Capture([a, Capture.from_dict(other).samples[2]])
        with self.assertRaises(ValueError):
            Capture([a], signals=[])
