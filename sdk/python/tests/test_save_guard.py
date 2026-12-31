"""Saving a circuit may change a different file's library resolution."""
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError


def write(path, name, ref=None, child=None, label="A"):
    library = f'<lib name="9" desc="file#{ref}"/>' if ref else ""
    part = f'<comp name="{child}" lib="9" loc="(150,40)"/>' if child else ""
    path.write_text(
        f'<project source="2.16.2.2" version="1.0">'
        f'<lib desc="#Wiring" name="0"/><lib desc="#I/O" name="4"/>{library}<main name="{name}"/>'
        f'<circuit name="{name}">{part}<comp name="Pin" lib="0" loc="(10,40)">'
        f'<a name="label" val="{label}"/></comp></circuit></project>', encoding="utf-8")


def edit(project):
    with project.edit() as draft:
        draft.main.pin("A").update(label="B")
        project.apply(draft)


class SaveGuard(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        library = self.root / "lib"
        library.mkdir()
        self.source = self.root / "original.circ"
        self.copy = self.root / "copy.circ"
        self.nested = library / "dep.circ"
        self.active = library / "leaf.circ"
        self.preferred = self.root / "leaf.circ"
        write(self.active, "leaf")
        write(self.nested, "dep", "../leaf.circ", "leaf")
        write(self.source, "main", "lib/dep.circ", "dep")

    def rejected(self, project, code, action, *args):
        snapshot = project.path, project.revision, project.dirty, project.dependencies
        with self.assertRaises(SDKError) as caught:
            action(*args)
        self.assertEqual(code, caught.exception.code)
        self.assertEqual(snapshot, (project.path, project.revision, project.dirty, project.dependencies))

    def test_new_name_cannot_capture_a_nested_basename_fallback(self):
        for start in (Project.open, Project.new_from_circuit):
            with self.subTest(start=start.__name__), start(self.source, trust_libraries=True) as p:
                edit(p)
                before = {f: f.read_bytes() for f in self.root.rglob("*.circ")}
                self.rejected(p, "LIBRARIES", p.save, self.preferred)
                self.assertFalse(self.preferred.exists())
                self.assertEqual(before, {f: f.read_bytes() for f in self.root.rglob("*.circ")})
                p.undo()
                self.assertEqual(p.main.pin("A").label, "A")
                p.redo()
                dest = self.root / (start.__name__ + ".circ")
                p.save(dest)
                with Project.open(dest, trust_libraries=True) as reopened:
                    self.assertEqual(reopened.main.pin("B").label, "B")
                    self.assertEqual(reopened.dependencies, p.dependencies)
            with Project.open(self.source, trust_libraries=True) as original:
                self.assertEqual(original.main.pin("A").label, "A")

    def test_external_preferred_file_requires_fresh_open(self):
        before = self.source.read_bytes()
        with Project.open(self.source, trust_libraries=True) as stale:
            edit(stale)
            write(self.preferred, "leaf", label="Changed")
            self.rejected(stale, "LIBRARIES", stale.save)
            self.rejected(stale, "LIBRARIES", stale.save, self.copy)
            self.assertEqual(self.source.read_bytes(), before)
            self.assertFalse(self.copy.exists())
            previous = stale.dependencies
        with Project.open(self.source, trust_libraries=True) as p:
            self.assertNotEqual(previous, p.dependencies)
            edit(p)
            p.undo()
            p.redo()
            p.save()
        with Project.open(self.source, trust_libraries=True) as p:
            self.assertEqual(p.main.pin("B").label, "B")

    def test_dangling_link_must_not_make_the_new_file_a_dependency(self):
        folder = self.nested.parent / "old"
        folder.mkdir()
        try:
            (folder / self.preferred.name).symlink_to("../../copy.circ")
        except (NotImplementedError, OSError):
            self.skipTest("cannot create symbolic links")
        write(self.nested, "dep", "old/leaf.circ", "leaf")
        with Project.open(self.source, trust_libraries=True) as p:
            edit(p)
            self.rejected(p, "LIBRARIES", p.save, self.copy)
            self.assertFalse(self.copy.exists())
            p.save()

    def test_matching_bytes_never_authorize_a_different_file(self):
        for replaced, code in [(self.source, "EXTERNAL_CHANGE"), (self.active, "LIBRARIES")]:
            with self.subTest(path=replaced), Project.open(self.source, trust_libraries=True) as p:
                edit(p)
                original = self.source.read_bytes()
                self.copy.write_bytes(original)
                self.rejected(p, "EXTERNAL_CHANGE", p.save, self.copy)
                self.assertEqual(self.copy.read_bytes(), original)
                self.copy.write_bytes(replaced.read_bytes())
                self.copy.replace(replaced)
                self.rejected(p, code, p.save)
                self.assertEqual(self.source.read_bytes(), original)

    def test_fork_cannot_follow_save_as_even_when_revision_bytes_match(self):
        with Project.open(self.source, trust_libraries=True) as p, p.edit() as old:
            old.main.pin("A").update(label="obsolete")
            revision = p.revision
            p.save(self.copy)
            self.assertEqual(p.revision, revision)
            self.rejected(p, "STALE_REVISION", p.apply, old)
            self.source.write_bytes(self.source.read_bytes() + b" ")
            edit(p)
            p.save()
        with Project.open(self.copy, trust_libraries=True) as p:
            self.assertEqual(p.main.pin("B").label, "B")

    def test_staged_asset_cannot_become_a_library_and_earlier_writes_roll_back(self):
        png = "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154"
        images = sorted((sha256(raw).hexdigest() + ".png", raw) for raw in [
            bytes.fromhex(png + "789c636035ba030001530114c77f61a80000000049454e44ae426082"),
            bytes.fromhex(png + "789c63f89fc2000003c90164de2412b90000000049454e44ae426082"),
        ])
        blocked = images[-1][0]
        write(self.root / blocked, "leaf")
        write(self.source, "main", "display-assets/" + blocked, "leaf")
        before = self.source.read_bytes()
        with Project.open(self.source, trust_libraries=True) as p:
            with p.edit() as draft:
                devices = draft.main.peripherals
                for i, (name, data) in enumerate(images):
                    file = self.root / "icon.png"
                    file.write_bytes(data)
                    icon = devices.import_image(file)
                    self.assertEqual(icon, "display-assets/" + name)
                    devices.button((350, 100 + i * 160), label="Icon", icon=icon)
                p.apply(draft)
            self.rejected(p, "IMAGE", p.save)
            self.assertEqual(self.source.read_bytes(), before)
            self.assertFalse((self.root / "display-assets").exists())
            p.undo()
            p.save()
            p.redo()
            self.rejected(p, "IMAGE", p.save)
            self.assertFalse((self.root / "display-assets").exists())

    def test_selected_definition_preserves_the_original_library_fallback(self):
        out = self.root / "out"
        out.mkdir()
        original = self.root / "lib" / "base.circ"
        write(original, "selection", "../out/leaf.circ", "leaf")
        with Project.open(original, trust_libraries=True) as p:
            dependencies = p.dependencies
        with Project.new_from_circuit(original, trust_libraries=True) as derived:
            edit(derived)
            self.rejected(derived, "LIBRARIES", derived.save, out / "leaf.circ")
            derived.save(out / "safe.circ")
            self.rejected(derived, "LIBRARIES", derived.save, out / "leaf.circ")
            self.assertFalse((out / "leaf.circ").exists())
        with Project.open(original, trust_libraries=True) as p:
            self.assertEqual(p.dependencies, dependencies)
        with Project.open(out / "safe.circ", trust_libraries=True) as p:
            self.assertEqual(p.main.pin("B").label, "B")
