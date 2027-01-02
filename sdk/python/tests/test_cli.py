from itertools import product
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import Project


class Commands(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.cases = self.home / "检查.json"

    def call(self, *args, code=0):
        result = subprocess.run([sys.executable, "-B", "-m", "vibelogisim", *args],
                                text=True, encoding="utf-8", capture_output=True, timeout=60)
        self.assertEqual(result.returncode, code, (result.stdout, result.stderr))
        return result.stdout

    def build(self, index=0):
        path = self.home / f"line {index}.circ"
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            a = c.input("A", (40, 100))
            b = c.input("B", (40, 180))
            y = c.output("Y", (240, 100 + 80 * index))
            c.connect((a, b)[index], y)
            p.apply(draft)
            p.save(path)
            return path, c.name, y.component.id

    def put(self, data):
        self.cases.write_text(json.dumps(data), encoding="utf-8-sig")

    def test_inspect_and_compare_two_three_out_of_four_designs(self):
        before, _, _ = self.build()
        after, circuit, part = self.build(1)
        self.assertIn(f"Main {circuit}", self.call("inspect", after))
        self.assertIn("Components +", self.call("diff", before, after))
        self.assertIn("Errors 0", self.call("check", after))
        listing = json.loads(self.call("inspect", after, "--circuit", circuit, "--json"))
        self.assertEqual(listing["circuits"][0]["parts"][-1]["id"], part)
        self.put([dict(inputs=dict(A=i, B=j), expected=dict(Y=i & j))
                  for i, j in product(range(2), repeat=2)])
        args = ("check", after, self.cases, "--before", before)
        text = self.call(*args, code=1)
        self.assertIn("Regressed 1", text)
        self.assertIn("Observed Y=0 -> Y=1", text)
        self.assertIn("Observed Y=1 -> Y=0", text)
        self.assertIn("Fixed 1", text)
        data = json.loads(self.call(*args, "--json", code=1))
        self.assertEqual(data["passed"], data["before"]["passed"])
        self.assertEqual(data["changes"]["regressed"][0]["inputs"], {"A": 0, "B": 1})
        self.assertEqual(data["changes"]["fixed"][0]["inputs"], {"A": 1, "B": 0})

    def test_pin_with_matching_name_from_another_library_is_not_a_drive(self):
        from vibelogisim import SDKError
        path, _, _ = self.build()
        text = path.read_text(encoding="utf-8").replace("#Wiring", "file#other.circ")
        path.write_text(text, encoding="utf-8")
        with Project.inspect(path) as drawing:
            self.assertEqual(drawing.main.one("Pin", label="A").origin, "library")
            with self.assertRaises(SDKError) as fault:
                drawing.main.pin("A")
            self.assertEqual(fault.exception.code, "NOT_FOUND")
        self.assertEqual(json.loads(self.call("inspect", path, "--json"))["circuits"][0]["pins"], [])

    def test_open_without_a_desktop_explains_how_to_supply_the_app(self):
        with patch.dict(os.environ, VIBE_SDK_APP=""):
            result = subprocess.run([sys.executable, "-B", "-m", "vibelogisim", "open", "设计.circ"],
                                    text=True, encoding="utf-8", capture_output=True, timeout=60)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, "")
        self.assertIn("absolute path to the app with --app", result.stderr)

    def test_open_pins_one_explicit_file_and_requires_trust_before_starting_the_app(self):
        from vibelogisim.__main__ import main
        path, _, _ = self.build()
        renamed = path.rename(self.home / "测试 '空 格'.circ")
        command = ["open", str(renamed), "--app", sys.executable]
        launch = [sys.executable, "--open-circuit", str(renamed.resolve())]
        with patch("os.execv") as start:
            main(command)
            start.assert_called_once_with(sys.executable, launch)
            start.reset_mock()
            text = renamed.read_text(encoding="utf-8")
            renamed.write_text(text.replace('#Wiring', 'file#absent.circ'), encoding="utf-8")
            with patch("sys.stderr"):
                self.assertEqual(main(command), 2)
            start.assert_not_called()
            main(command + ["--trust-libraries"])
            start.assert_called_once_with(sys.executable, launch)

    def test_sequence_and_precise_errors(self):
        path, _, part = self.build()
        plan = dict(inputs=dict(A=0, B=0), ticks=2,
                    events=[dict(tick=1, input="A", value=1)],
                    watches=[dict(component=part, port=0, expected=[dict(tick=1, value=1)])])
        self.put(plan)
        args = ("check", path, self.cases)
        result = json.loads(self.call(*args, "--json"))
        self.assertEqual(result["passed"], 1)
        self.assertEqual(result["throughTick"], 2)
        plan["watches"][0]["expected"][0]["value"] = 0
        self.put(plan)
        self.assertIn("Tick 1", self.call(*args, code=1))
        plan["watches"][0] = dict(pin="Y", expected=[dict(tick=1, value=0)])
        self.put(plan)
        self.assertIn("Tick 1  Y  Expected 0  Observed 1", self.call(*args, code=1))
        plan["watches"][0].pop("expected")
        self.put(plan)
        self.assertIn("Samples only", self.call(*args, code=1))
        self.cases.write_text('{"ticks": 1, "ticks": 2}', encoding="utf-8")
        bad = json.loads(self.call(*args, "--json", code=2))
        self.assertIn("Duplicate JSON field", bad["error"]["message"])
        self.assertIn("error", json.loads(self.call("inspect", self.home / "missing.circ", "--json", code=2)))

    def test_check_errors_are_english_and_preserve_user_supplied_names(self):
        path, _, _ = self.build()
        self.put({})
        invalid = json.loads(self.call("check", path, self.cases, "--json", code=2))
        self.assertFalse(invalid["ok"])
        self.assertEqual(invalid["error"]["code"], "ERROR")
        self.assertIn("sequence fields", invalid["error"]["message"])
        self.assertIn("ticks", invalid["error"]["message"])
        missing = json.loads(self.call("check", path, "--circuit", "计数器", "--json", code=2))
        self.assertEqual(missing, {"ok": False, "error": {
            "code": "NOT_FOUND", "message": "Could not find circuit 计数器."}})

    def test_malformed_xml_keeps_the_line_number_and_original_cause(self):
        path = self.home / "损坏.circ"
        path.write_text("<project>\n<计数器>", encoding="utf-8")
        for args in (("inspect", path), ("check", path), ("diff", path, path)):
            with self.subTest(command=args[0]):
                result = json.loads(self.call(*args, "--json", code=2))
                self.assertEqual(result, {"ok": False, "error": {
                    "code": "INVALID_DOCUMENT",
                    "message": "Malformed XML on line 2. Missing closing tag for <计数器>."}})
        path.write_text("<project>\n<foo>\n</bar>", encoding="utf-8")
        result = json.loads(self.call("inspect", path, "--json", code=2))
        self.assertEqual(result["error"]["code"], "INVALID_DOCUMENT")
        message = result["error"]["message"]
        self.assertIn("Malformed XML on line 3", message)
        self.assertIn("foo", message)
        self.assertIn("bar", message)

    def test_help_is_in_english_including_nested_commands(self):
        commands = ["", "inspect", "diff", "components", "open", "check", "connect", "guide", "run", "live",
                    "live list", "live inspect", "live render", "live reference", "live change", "live check"]
        for command in commands:
            with self.subTest(command=command):
                text = self.call(*command.split(), "--help")
                self.assertIn("vibelogisim", text)
                self.assertNotRegex(text, r"[\u4e00-\u9fff]")
        self.assertIn("vibelogisim guide --lang zh", self.call("--help"))
        self.assertIn("Exit codes", self.call("check", "--help"))

    def test_guide_languages_share_examples_and_api_but_select_local_pages(self):
        from vibelogisim._guide import TOPICS
        en = json.loads(self.call("guide", "--json"))
        zh = json.loads(self.call("guide", "--lang", "zh", "--json"))
        self.assertEqual(en["guides"].keys(), zh["guides"].keys())
        self.assertEqual(en["examples"].keys(), zh["examples"].keys())
        for name in TOPICS:
            english, chinese = en["guides"][name], zh["guides"][name]
            self.assertNotRegex(english["title"], r"[\u4e00-\u9fff]")
            self.assertRegex(chinese["title"], r"[\u4e00-\u9fff]")
            self.assertEqual(Path(chinese["path"]), Path(english["path"]).parent / "zh" / f"{name}.md")
        for name, item in en["examples"].items():
            self.assertEqual(item["path"], zh["examples"][name]["path"])
            self.assertNotEqual(item["title"], zh["examples"][name]["title"])
        for args in ((), ("--lang", "en")):
            self.assertIn("[中文](zh/projects.md)", self.call("guide", "projects", *args))
        with patch.dict(os.environ, PYTHONIOENCODING="cp1252"):
            page = self.call("guide", "projects", "--lang", "zh")
            data = json.loads(self.call("guide", "--lang", "zh", "projects", "--json"))
        self.assertIn("[English](../projects.md)", page)
        self.assertEqual(data, dict(path=zh["guides"]["projects"]["path"], content=page))
        for name in ("Simulation.read", "examples/peripherals"):
            self.assertEqual(self.call("guide", name), self.call("guide", name, "--lang", "zh"))
        self.assertIn("[English](../peripherals.md)", self.call("guide", "peripherals", "--lang", "zh"))
        self.call("guide", "--lang", "../zh", code=2)
        self.call("guide", "--lang", "zh", "../projects", code=2)
        self.call("guide", "examples/../projects", code=2)

    def test_agent_guide_uses_the_installed_language_pair(self):
        import vibelogisim
        self.assertIn("vibelogisim guide agent", self.call("--help"))
        self.assertIn("vibelogisim guide agent", vibelogisim.__doc__)
        english = self.call("guide", "agent")
        self.assertEqual(english, self.call("guide", "agent", "--lang", "en"))
        self.assertIn("[中文](zh/agent.md)", english)
        chinese = self.call("guide", "agent", "--lang", "zh")
        self.assertIn("[English](../agent.md)", chinese)
        for page, args in ((english, ()), (chinese, ("--lang", "zh"))):
            entry = json.loads(self.call("guide", "agent", *args, "--json"))
            self.assertEqual(Path(entry["path"]).name, "agent.md")
            self.assertEqual(entry["content"], page)
            self.assertEqual(Path(entry["path"]).read_text(encoding="utf-8"), page)

    def test_help_ships_with_the_same_local_examples_that_run(self):
        data = json.loads(self.call("guide", "--json"))
        self.assertIn("sequence", data["guides"])
        self.assertIn("repair", data["examples"])
        example = Path(data["examples"]["inverter"]["path"])
        self.assertEqual(self.call("guide", "examples/inverter"), example.read_text(encoding="utf-8"))
        self.assertIn("A=1  Y=0", self.call("run", "--example", "inverter"))
        self.assertIn("api", data["guides"])
        self.assertIn("ram", data["examples"])
        self.assertEqual(self.call("guide", "ram"), self.call("guide", "examples/ram"))
        entry = json.loads(self.call("guide", "Simulation.memory", "--json"))
        self.assertEqual(entry["path"], data["guides"]["api"]["path"])
        self.assertIn("Simulation.memory(", entry["content"])
        self.assertNotIn("### Simulation.read", entry["content"])
        section = self.call("guide", "Simulation")
        self.assertIn(entry["content"], section)
        self.assertIn("### Simulation.received", section)
        self.assertNotIn("## Source", section)
        reports = self.call("guide", "Report")
        self.assertIn("vibelogisim guide sequence.Report", reports)
        self.assertIn("vibelogisim guide vectors.Report", reports)
        self.assertIn("with_expected", reports)
        self.assertNotIn("###", reports)
        self.assertEqual(self.call("guide", "report.with_expected"),
                         self.call("guide", "sequence.Report.with_expected"))
        fields = json.loads(self.call("guide", "Report.failed", "--json"))["content"]
        self.assertIn("### sequence.Report.failed", fields)
        self.assertIn("### vectors.Report.failed", fields)
        self.assertNotIn("### sequence.Report.record", fields)
        self.call("guide", "../README", code=2)
        self.call("run", "--example", "../inverter", code=2)

    def test_run_preserves_arguments_and_script_path(self):
        path = self.home / "test spaces.py"
        path.write_text('from vibelogisim import Project\nimport sys\nprint(sys.argv[1])\n', encoding="utf-8")
        self.assertEqual(self.call("run", path, "--app").strip(), "--app")
