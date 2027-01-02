"""Share an editable project without collecting neighboring files or debug state."""
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.sax.saxutils import quoteattr
from unittest.mock import patch
from zipfile import ZipFile
import hashlib
import json
import os
import shutil
import unittest

from vibelogisim import Project, SDKError


def circuit(name="Unit", *, libraries="", settings="", components=""):
    return f'''<project source="2.7.1" version="1.0">
    <lib name="0" desc="#Wiring"/>{libraries}
    <main name="{name}"/>{settings}
    <circuit name="{name}">{components}</circuit>
    </project>'''


def lib(slot, path, tools=""):
    return f'<lib name="{slot}" desc={quoteattr("file#" + str(path))}>{tools}</lib>'


class PortableExport(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.folder = self.root / "source"
        self.folder.mkdir()
        self.board = self.folder / "board.circ"
        self.logic = self.folder / "logic.circ"
        self.target = self.root / "copy.zip"
        self.logic.write_text(circuit(), encoding="utf-8")

    def test_send_edit_save_reopen_and_return_with_only_referenced_files(self):
        private = self.folder / "unrelated.circ"
        private.write_text(circuit("Private"), encoding="utf-8")
        for name in ("shortcut", "toolbar", "preset"):
            (self.folder / f"{name}.circ").write_text(circuit(name), encoding="utf-8")
        settings = ('<mappings><tool lib="2" name="shortcut" map="Button2"/></mappings>'
                    '<toolbar><tool lib="3" name="toolbar"/></toolbar>')
        preset = '<tool name="preset"><a name="label" val="mine"/></tool>'
        raw = circuit("Board", libraries=(
            lib(1, self.folder / "stale" / "logic.circ") + lib(2, "shortcut.circ")
            + lib(3, "toolbar.circ") + lib(4, "preset.circ", preset) + lib(5, private)),
            settings=settings, components='<comp name="Unit" lib="1" loc="(80,80)"/>')
        self.board.write_text(raw, encoding="utf-8")
        with Project.open(self.board, trust_libraries=True) as p:
            with p.edit() as draft:
                draft.add_circuit("Unapplied")
                receipt = p.export(self.target)
            self.assertEqual(receipt["sourceRevision"], p.revision)
            self.assertEqual(receipt["bytes"], self.target.stat().st_size)
        self.assertEqual(self.board.read_text(encoding="utf-8"), raw)
        shutil.rmtree(self.folder)
        with ZipFile(self.target) as archive:
            files = set(archive.namelist())
            self.assertEqual(len(files), 6)
            self.assertIsNone(receipt["logisim"])
            self.assertEqual(receipt["verification"], {"files": 5, "trial": "externalLibraries"})
            self.assertFalse(any("unrelated" in path or "observations/" in path for path in files))
            for path in files:
                self.assertNotIn(str(self.root), archive.read(path).decode())
            metadata = json.loads(archive.read("project-version.json"))
            self.assertNotIn("documentId", metadata)
            self.assertEqual(metadata["files"], {
                key: hashlib.sha256(archive.read(key)).hexdigest()
                for key in files if key != "project-version.json"
            })
            entry = receipt["entry"]
            frozen = archive.read(entry)
            self.assertEqual(metadata["artifactSha256"], hashlib.sha256(frozen).hexdigest())
            self.assertIn(settings.encode(), frozen)
            self.assertIn(preset.encode(), frozen)
            self.assertNotIn(b"Unapplied", frozen)
            archive.extractall(self.root / "recipient")

        received = self.root / "recipient" / entry
        with Project.open(received, trust_libraries=True) as p:
            with p.edit() as d:
                d.add_circuit("Added")
                p.apply(d)
            p.save()
        with Project.open(received, trust_libraries=True) as p:
            p.circuit("Added")
            returned = self.root / "returned.zip"
            p.export(returned)
        shutil.rmtree(self.root / "recipient")
        with ZipFile(returned) as archive:
            self.assertEqual(set(archive.namelist()), files)
            archive.extractall(self.root / "returned")
        with Project.open(self.root / "returned" / entry, trust_libraries=True) as p:
            p.circuit("Added")
            self.assertEqual(p.main.one("Unit").location, (80, 80))

    def test_external_library_replaced_before_export(self):
        self.board.write_text(circuit("Board", libraries=lib(1, self.logic),
                                      components='<comp name="Unit" lib="1" loc="(80,80)"/>'),
                              encoding="utf-8")
        with Project.open(self.board, trust_libraries=True) as p:
            self.logic.write_text(circuit("Replaced"), encoding="utf-8")
            with self.assertRaises(SDKError) as raised:
                p.export(self.target)
            self.assertEqual(raised.exception.code, "LIBRARIES")
            self.assertFalse(self.target.exists())

    def test_read_only_temp_root_still_verifies_the_zip_beside_its_destination(self):
        # A regular file is never a usable temp directory, even for a privileged runner.
        source = self.logic.read_bytes()
        out = self.root / "delivery"
        out.mkdir()
        zip_path = out / "circuit.zip"
        env = {name: str(self.logic) for name in ("TEMP", "TMP", "TMPDIR")}
        with patch.dict(os.environ, env), Project.open(self.logic) as project:
            receipt = project.export(zip_path)
            self.assertEqual(receipt["verification"], {"files": 1, "trial": "completed"})
            original = zip_path.read_bytes()
            with self.assertRaises(SDKError) as rejected:
                project.export(zip_path)
            self.assertEqual(rejected.exception.code, "ALREADY_EXISTS")
            self.assertEqual(zip_path.read_bytes(), original)
        self.assertEqual(list(out.iterdir()), [zip_path])
        self.assertEqual(list(self.folder.iterdir()), [self.logic])
        self.assertEqual(self.logic.read_bytes(), source)
        with ZipFile(zip_path) as archive:
            archive.extractall(self.root / "reopened")
        with Project.open(self.root / "reopened" / receipt["entry"]) as reopened:
            self.assertEqual(reopened.main.name, "Unit")

    def test_unsaved_changes_are_packaged_without_overwriting_files(self):
        with Project.new() as project:
            with project.edit() as draft:
                draft.add_circuit("Applied")
                project.apply(draft)
            receipt = project.export(self.target)
            original = self.target.read_bytes()
            with ZipFile(self.target) as archive:
                self.assertIn(b"Applied", archive.read(receipt["entry"]))
            with self.assertRaises(SDKError):
                project.export(self.target)
            self.assertEqual(self.target.read_bytes(), original)
            with self.assertRaises(SDKError):
                project.export(self.board)
            self.assertFalse(self.board.exists())
            self.assertEqual(receipt["sourceRevision"], project.revision)
