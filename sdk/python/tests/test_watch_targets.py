"""Compare the source of an interface across edits, including identical unlabelled parts."""
import contextlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import CircuitTest, Project, SDKError, Sequence, Vectors
from vibelogisim.__main__ import main


def board(path, *, swap=False, repair=False):
    with Project.new() as project, project.edit() as draft:
        c = draft.main
        for y, name in zip((100, 220), ("B", "A") if swap else ("A", "B")):
            source = c.place("Constant", (100, y), library="#Wiring",
                             value="0x1" if name == "A" or repair else "0x0")
            c.connect(source.out, c.output(name, (220, y)))
        project.apply(draft)
        project.save(path)


def case(**watch):
    return Sequence(dict(ticks=1, watches=[dict(**watch, expected=[dict(tick=1, value=1)])]))


class Targets(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / 'input.circ'
        board(self.path)

    def test_rebind_driver_and_keep_physical_reading_separate(self):
        with Project.open(self.path) as project:
            port = project.main.pin('B')[0].source
            seq = Sequence.from_steps(inputs={}, steps=[()], expected={("driver", "B"): {1: 1}})
            self.assertEqual(list(seq.steps())[1].expected[("driver", "B")], 1)
            original = seq.check(project.main)
            frozen = case(component=port.component.id, port=port.index)
            raw = frozen.check(project.main)
            self.assertEqual((original.origin, original.dirty), ("file", False))
            self.assertEqual(raw.failed[0].value, 0)
            self.assertEqual(original.trace(("driver", "B")), (0, 0))
            self.assertEqual(raw.trace((port.component.id, port.index), bits=True), ("0", "0"))
            with self.assertRaises(SDKError):
                original.trace("B")
            question = CircuitTest.from_failure(original)
            self.assertEqual(question.cases.to_dict()["watches"][0]["driver"], "B")
            self.assertEqual(original.failed[0].failure().port(project), port)
            self.assertEqual(original.to_dict()["targets"][0]["component"], port.component.id)

        for repair in (False, True):
            path = self.path.with_name(f"board-{repair}.circ")
            board(path, swap=True, repair=repair)
            with Project.open(path) as p:
                retest = question.check(p)
                self.assertNotEqual(retest.rows[0].component, original.rows[0].component)
                diff = original.compare(retest)
                self.assertEqual((len(diff.fixed), len(diff.still_failed)), (int(repair), int(not repair)))
                old_place = frozen.check(p.main)
                self.assertEqual(old_place.passed, 1)
                self.assertEqual(raw.compare(old_place).incomparable[0].reason, "ADDRESS")
                self.assertEqual(len(raw.compare(old_place, by_address=True).fixed), 1)

    def test_bad_driver_does_not_fall_back_to_a_pin(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            c.output("Y", (300, 100))
            self.assertEqual(case(driver="missing").check(c).error, "NOT_FOUND")
            result = case(driver="Y").check(c)
            self.assertEqual(result.error, "UNRESOLVED")
            self.assertFalse(result.completed)
            self.assertIsNone(result.rows[0].component)
            with self.assertRaises(SDKError) as e:
                result.trace(("driver", "Y"))
            self.assertEqual(e.exception.code, "UNAVAILABLE")
            c.input("In", (10, 100))
            seq = Sequence(dict(inputs={"In": 0}, ticks=1, watches=[dict(driver="In")]))
            self.assertEqual(seq.check(c).error, "NOT_OUTPUT")
        for bad in [dict(driver="Y", pin="Y"), dict(driver="Y", component="z", port=0),
                    dict(driver=" "), dict(driver=False)]:
            with self.assertRaises(ValueError):
                case(**bad)

    def test_reports_describe_the_origin_at_measurement(self):
        cases = Vectors([dict(inputs={}, expected=dict(A=1, B=0))])
        with Project.open(self.path) as p, p.edit() as d:
            saved = cases.check(p.main)
            d.main.one("Constant", at=(100, 220)).update(value="0x1")
            draft = cases.check(d.main)
            seq = case(driver="B").check(d.main)
            p.apply(d)
            memory = cases.check(p.main)
            p.save()
            self.assertTrue(memory.completed)
            self.assertTrue(memory.dirty)
            self.assertEqual([saved.origin, draft.origin, seq.origin, memory.origin, p.origin],
                             ["file", "draft", "draft", "memory", "file"])
            self.assertEqual({t["pin"] for t in memory.to_dict()["targets"]}, {"A", "B"})
            self.assertEqual(seq.revision, memory.revision)
            self.assertNotIn(str(self.path), json.dumps(seq.to_dict()))

    def test_live_check_selects_a_window_and_never_falls_back_to_disk(self):
        path = self.path.with_suffix(".json")
        case(driver="B").save(path)
        output = io.StringIO()
        args = ["live", "check", str(path), "--window", "second", "--file", str(self.path), "--json"]
        with patch.object(Project, "attach", side_effect=SDKError("stale", code="STALE_WORKSPACE")) as attach, \
                patch.object(Project, "open") as disk, contextlib.redirect_stdout(output):
            self.assertEqual(main(args), 2)
            self.assertEqual(json.loads(output.getvalue())["error"]["code"], "STALE_WORKSPACE")
            attach.assert_called_once_with(str(self.path), window="second")
            disk.assert_not_called()


if __name__ == "__main__":
    unittest.main()
