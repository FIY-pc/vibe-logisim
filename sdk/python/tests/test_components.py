"""Build, relocate and simulate the guide's self-contained sample library."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from vibelogisim import Project, SDKError, components


SDK = Path(__file__).resolve().parents[1]
ENTRY = "demo.InverterLibrary"


class ComponentBuilder(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.sender = self.root / "元件 工程"
        self.src = self.sender / "源码"
        self.assets = self.sender / "资源"
        self.output = self.sender / "lib/demo.jar"
        (self.src / "demo").mkdir(parents=True)
        (self.assets / "demo").mkdir(parents=True)
        guide = (SDK / "components.md").read_text(encoding="utf-8")
        sources = re.findall(r"^```java\n(.*?)^```", guide, re.M | re.S)
        for name, code in zip(["InverterLibrary", "DemoNot"], sources, strict=True):
            (self.src / f"demo/{name}.java").write_text(code, encoding="utf-8")
        (self.assets / "demo/label.txt").write_text("反相器", encoding="utf-8")

    def build(self, entry=ENTRY):
        return components.build_jar(self.src, entry, self.output, resources=self.assets)

    def test_cli_and_api_produce_identical_archives_without_neighboring_files(self):
        (self.src / "notes.txt").write_text("private")
        helpers = self.src / "辅助 类"
        helpers.mkdir()
        (helpers / "反相.java").write_text("package demo; public class 反相 {}", encoding="utf-8")
        (self.sender / "Unrelated.java").write_text("not a class")
        (self.assets / ".env").write_text("not an asset")
        (self.assets / "图 标.bin").write_bytes(b"\x00\xff")
        expected = self.build().read_bytes()
        with ZipFile(self.output) as archive:
            self.assertEqual(set(archive.namelist()), {
                "META-INF/MANIFEST.MF", "demo/InverterLibrary.class", "demo/DemoNot.class",
                "demo/反相.class", "demo/label.txt", "图 标.bin",
            })
            self.assertEqual(archive.read("图 标.bin"), b"\x00\xff")
            self.assertIn(b"\r\nLibrary-Class: demo.InverterLibrary\r\n\r\n",
                          archive.read("META-INF/MANIFEST.MF"))
            self.assertEqual(int.from_bytes(archive.read("demo/DemoNot.class")[6:8], "big"), 52)
        other = self.root / "另一个 文件.jar"
        result = subprocess.run(
            [sys.executable, "-I", "-B", SDK / "vibe.py", "components", self.src,
             "--library", ENTRY, "--resources", self.assets, "-o", other, "--json"],
            capture_output=True, text=True, encoding="utf-8", cwd=self.root, timeout=60,
            env=dict(os.environ, JDK_JAVAC_OPTIONS="-processor Missing", JAVA_TOOL_OPTIONS="-notAnOption"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), {"path": str(other), "libraryClass": ENTRY})
        self.assertEqual(other.read_bytes(), expected)
        with self.assertRaises(FileExistsError):
            self.build()
        self.assertEqual(self.output.read_bytes(), expected)

    def test_compilation_does_not_run_the_library(self):
        source = self.src / "demo/InverterLibrary.java"
        code = source.read_text(encoding="utf-8").replace(
            "extends Library {", 'extends Library { public InverterLibrary() { throw new AssertionError(); }')
        source.write_text(code, encoding="utf-8")
        self.assertTrue(self.build().is_file())

    def test_only_trusted_load_runs_the_library_and_the_recipient_can_use_it(self):
        self.build()
        with Project.new() as project:
            project.save(self.sender / "main.circ")
            with project.edit() as draft:
                with self.assertRaises(SDKError):
                    draft.add_jar_library("lib/demo.jar")
                library = draft.add_jar_library("lib/demo.jar", trust_library=True)
                part = draft.main.place("DemoNot", (180, 100), library=library)
                draft.main.connect(draft.main.input("A", (60, 100)), part[0])
                draft.main.connect(part[1], draft.main.output("Y", (260, 100)))
                project.apply(draft)
            project.save()
            archive = self.root / "sent.zip"
            receipt = project.export(archive)
            self.assertEqual(receipt["verification"]["trial"], "externalLibraries")
        shutil.rmtree(self.sender)
        recipient = self.root / "接收 工程"
        with ZipFile(archive) as package:
            package.extractall(recipient)
        # DemoNot's constructor needs the label from inside its own JAR.
        with Project.open(recipient / receipt["entry"], trust_libraries=True) as project:
            with project.simulate() as run:
                self.assertEqual([run.set(A=x).read("Y") for x in (0, 1, 0)], [1, 0, 1])

    def test_invalid_entry_points_and_compile_errors_do_not_publish(self):
        with self.assertRaises(ValueError):
            self.build("demo.Library\nClass-Path: another.jar")
        with self.assertRaisesRegex(SDKError, "Library"):
            self.build("demo.DemoNot")
        (self.src / "Invalid.java").write_text("not Java")
        with self.assertRaisesRegex(SDKError, "Invalid.java"):
            self.build()
        self.assertFalse(self.output.exists())

    def test_resources_cannot_supply_classes_or_manifest(self):
        for name in ["demo/Shadow.class", "extra.jar", "META-INF/MANIFEST.MF"]:
            with self.subTest(name=name):
                extra = self.assets / name
                extra.parent.mkdir(exist_ok=True)
                extra.write_bytes(b"extra")
                with self.assertRaises(ValueError):
                    self.build()
                extra.unlink()
        self.assertFalse(self.output.exists())

    def test_links_in_either_tree_are_rejected(self):
        try:
            (self.src / "linked").symlink_to(self.assets, target_is_directory=True)
        except OSError:
            self.skipTest("Cannot create links on this system")
        with self.assertRaises(ValueError):
            self.build()
        (self.src / "linked").unlink()
        (self.assets / "linked.txt").symlink_to(self.src / "demo/DemoNot.java")
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_resource_hard_links_are_rejected(self):
        neighbor = self.sender / "notes.txt"
        neighbor.write_text("notes")
        try:
            (self.assets / "linked.txt").hardlink_to(neighbor)
        except OSError:
            self.skipTest("Cannot create hard links on this system")
        with self.assertRaises(ValueError):
            self.build()
        self.assertFalse(self.output.exists())

    def test_broken_bundle_cannot_substitute_a_system_jdk(self):
        (self.root / "product.json").write_text("{}")
        with patch.object(components, "__file__", str(self.root / "sdk/python/vibelogisim/components.py")):
            with self.assertRaisesRegex(SDKError, "bundled Java"):
                self.build()
        self.assertFalse(self.output.exists())

    def test_installed_sdk_explains_and_accepts_a_user_supplied_toolchain(self):
        filename = self.root / "site-packages/vibelogisim/components.py"
        jar = self.root / "Logisim-ITA.jar"
        compiler = self.root / "bin" / ("javac.exe" if os.name == "nt" else "javac")
        with patch.object(components, "__file__", str(filename)), patch.object(sys, "prefix", str(self.root)), \
                patch.dict(os.environ, PATH="", JAVA_HOME=str(self.root), VIBE_LOGISIM_JAR=str(jar)):
            with self.assertRaisesRegex(SDKError, "VIBE_LOGISIM_JAR"):
                components._toolchain()
            jar.touch()
            with self.assertRaisesRegex(SDKError, "JAVA_HOME"):
                components._toolchain()
            compiler.parent.mkdir()
            compiler.touch(mode=0o755)
            self.assertEqual(components._toolchain(), (compiler, jar))
