"""One requirement passes between a script, the CLI and an independent reader."""
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import subprocess
import sys
import unittest
from unittest.mock import patch

from vibelogisim import CircuitTest, Project, SDKError, Sequence, Vectors


class GeneratedFiles(unittest.TestCase):
    def test_refresh_requires_opt_in_and_keeps_the_last_file_on_failure(self):
        rows = Vectors([{"inputs": {"A": 1}, "expected": {"Y": 1}}])
        seq = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}], expected={"Y": {1: 1}})
        for case in (seq, rows, CircuitTest("Unit", seq)):
            with self.subTest(kind=type(case).__name__), TemporaryDirectory() as folder:
                target = Path(folder) / "generated.json"
                target.write_bytes(b"previous")
                with self.assertRaises(FileExistsError):
                    case.save(target)
                with self.assertRaises(TypeError):
                    case.save(target, overwrite="false")
                with patch.object(Path, "replace", side_effect=OSError), self.assertRaises(OSError):
                    case.save(target, overwrite=True)
                self.assertEqual(target.read_bytes(), b"previous")
                self.assertEqual(list(Path(folder).iterdir()), [target])
                case.save(target, overwrite=True)
                value = Vectors.to_list if isinstance(case, Vectors) else type(case).to_dict
                self.assertEqual(value(type(case).load(target)), value(case))


class CaseFiles(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.test = self.folder / "case.json"
        self.design = self.folder / "board.circ"
        with Project.new() as doc, doc.edit() as draft:
            cell = draft.add_circuit("Unit")
            cell.connect(cell.input("A", (50, 80)), cell.output("Y", (260, 80)))
            doc.apply(draft)
            doc.save(self.design)

    def command(self, *argv, expected):
        p = subprocess.run([sys.executable, "-B", "-m", "vibelogisim", *argv],
                           text=True, encoding="utf-8", capture_output=True, timeout=90)
        self.assertEqual(p.returncode, expected, (p.stdout, p.stderr))
        return p.stdout

    def test_added_input_prevents_old_vectors_from_counting_as_passed(self):
        cases = Vectors([dict(inputs=dict(A=i), expected=dict(Y=i)) for i in range(2)])
        with Project.open(self.design) as doc, doc.edit() as d:
            c = d.circuit("Unit")
            cases.check(c).assert_passed()
            wrong = Vectors([dict(inputs=dict(A=0), expected=dict(Y=1))]).check(c)
            with self.assertRaises(SDKError) as error:
                wrong.assert_passed()
            self.assertEqual(error.exception.code, "MISMATCH")
            c.input("Enable", (50, 160))
            missing = cases.check(c)
            self.assertFalse(missing.failed)
            self.assertEqual(len(missing.unavailable), 2)
            with self.assertRaisesRegex(SDKError, "INPUTS") as error:
                missing.assert_passed()
            self.assertEqual(error.exception.code, "UNAVAILABLE")

    def test_first_failed_step_keeps_only_prior_stimuli_and_original_expectation(self):
        case = CircuitTest("Unit", Sequence(dict(
            ticks=4, inputs={"A": 0},
            events=[dict(tick=t, input="A", value=v) for t, v in [(2, 1), (4, 0)]],
            watches=[dict(pin="Y", expected=[dict(tick=t, value=0) for t in (0, 2, 4)])])))
        with Project.open(self.design) as doc:
            report = case.check(doc)
            self.assertEqual(report.passed, 2)
            CircuitTest.from_failure(report).save(self.test)
        loaded = CircuitTest.load(self.test)
        self.assertEqual(loaded.to_dict(), {"circuit": "Unit", "cases": {
            "ticks": 2, "inputs": {"A": 0}, "events": [{"input": "A", "tick": 2, "value": 1}],
            "watches": [{"pin": "Y", "expected": [{"tick": 2, "value": 0}]}]}})
        args = ("check", self.design, self.test, "--json")
        outcome = json.loads(self.command(*args, expected=1))
        self.assertEqual(outcome["checks"][0]["value"], 1)
        self.assertEqual(outcome["circuit"], "Unit")
        self.command(*args, "--circuit", "main", expected=2)

    def test_one_batch_keeps_failures_and_unreadable_files_separate(self):
        case = CircuitTest("Unit", Vectors([
            {"inputs":{"A":0},"expected":{"Y":0}},
            {"inputs":{"A":1},"expected":{"Y":0}},
        ]))
        case.save(self.test)
        with self.assertRaises(FileExistsError):
            case.save(self.test)
        rows = self.command("run", "--example", "batch", self.test,
                            self.folder / "missing.circ", self.design, expected=1)
        error, result = map(json.loads, rows.splitlines())
        self.assertEqual((error["status"], result["status"]), ("error", "failed"))
        self.assertEqual(result["example"], {"circuit":"Unit", "cases":[case.cases.to_list()[1]]})
        self.assertNotIn(str(self.folder), rows)

    def test_portable_cases_reject_mixed_input_and_result_data(self):
        for raw in ['{"cases":[], "circuit":"Unit","circuit":"other"}',
                    '{"cases":[], "circuit":"Unit","path":"somewhere"}',
                    '{"circuit":"Unit","cases":{"ticks":1,"watches":[{"pin":"Y"}]}}']:
            self.test.write_text(raw, encoding="utf-8")
            with self.assertRaises(ValueError):
                CircuitTest.load(self.test)
