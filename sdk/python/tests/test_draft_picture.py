"""Render an unpublished edit with the real native drawing worker."""
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from vibelogisim import Client, Project, SDKError, Vectors


class DraftPicture(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_the_same_drawing_code_works_offline_and_in_an_unpublished_edit(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "inverter.circ"

        def draw(c, name):
            out = c.one("NOT Gate").out
            return c.picture(self.folder / name, highlight=out.wires, mark=out)

        with Project.open(example) as doc, doc.edit() as draft:
            full = doc.main.picture(self.folder / "full.png")
            self.assertNotIn("focus", full)
            detail = draw(doc.main, "before.png")
            self.assertTrue(detail["complete"])
            self.assertLess(detail["width"], full["width"])
            wire, port = detail["focus"]["items"]
            self.assertEqual((wire["kind"], wire["x"], wire["width"]), ("wire", 200, 80))
            self.assertEqual((port["kind"], port["port"], port["x"], port["mark"]),
                             ("port", 0, 200, True))
            draft.main.pin("Y").update(label="Draft")
            preview = draw(draft.main, "after.png")
            self.assertEqual(preview["revision"], draft.revision)
            self.assertNotEqual(preview["revision"], doc.revision)
            self.assertEqual(doc.main.pin("Y").label, "Y")
            self.assertFalse(doc.dirty)
            with Client() as client, self.assertRaises(SDKError) as error:
                client.location(doc.main.pin("Y"))
            self.assertEqual(error.exception.code, "REFERENCE")
            with self.assertRaises(FileExistsError):
                draw(draft.main, "before.png")

    def test_points_keep_the_exact_instance_even_with_identical_segments(self):
        rejected = self.folder / "rejected.png"
        with Project.new() as project, project.edit() as d:
            cell = d.add_circuit("Unit")
            cell.connect(cell.input("A", (60, 80)), cell.output("Y", (280, 80)))
            left = d.main.place(cell, (200, 100)).inside
            second = d.main.place(cell, (200, 200))
            right = second.inside
            wire, = right.wires
            part = right.pin("A")
            old = d.revision
            info = right.picture(self.folder / "instance.png", highlight=iter([wire, part, wire]),
                                 mark=[part, part.out])["focus"]
            self.assertEqual((info["root"], info["instance"], info["circuit"]),
                             ("main", [second.id], "Unit"))
            self.assertEqual([(i["kind"], i.get("mark")) for i in info["items"]],
                             [("wire", None), ("component", True), ("port", True)])
            for foreign in (left.wires[0], cell.pin("A"), left.pin("A").out):
                with self.subTest(foreign=foreign), self.assertRaises(SDKError) as error:
                    right.picture(rejected, highlight=wire, mark=foreign)
                self.assertEqual(error.exception.code, "REFERENCE")
            self.assertEqual(d.revision, old)
            cell.pin("Y").update(label="Q")
            with self.assertRaises(SDKError) as error:
                right.picture(rejected, highlight=wire)
            self.assertEqual(error.exception.code, "STALE_REVISION")
            self.assertFalse(project.main.components)
            self.assertFalse(rejected.exists())

    def test_unmarked_or_misdirected_preview_is_not_written(self):
        path = self.folder / "wrong.png"
        with Project.new() as project, project.edit() as d:
            a = d.main.input("A", (70, 90))
            reply = dict(revision=d.revision, circuit="main", png="")
            with patch.object(d, "_request", return_value=reply):
                for focus in (None, dict(circuit="main", root="main", instance=[], items=[]),
                              dict(circuit="main", root="main", instance=["other"], items=[{}])):
                    reply["focus"] = focus
                    with self.assertRaises(SDKError) as error:
                        d.main.picture(path, highlight=a)
                    self.assertEqual(error.exception.code, "PROTOCOL")
            self.assertFalse(path.exists())

    def test_reading_a_draft_and_a_project_observes_each_revision(self):
        example = Path(__file__).resolve().parents[1] / "examples" / "inverter.circ"
        with Project.open(example) as doc, doc.edit() as draft:
            original = doc.source()
            self.assertEqual(original, example.read_text())
            draft.main.pin("Y").update(label="NewOutput")
            updated = draft.source()
            self.assertIn("NewOutput", updated)
            self.assertEqual(doc.source(), original)
            info = doc.picture(self.folder / "before.png")
            self.assertEqual(info["revision"], doc.revision)
            doc.apply(draft)
            self.assertEqual(doc.source(), updated)
            self.assertEqual(original, example.read_text())

    def test_preview_uses_draft_without_publishing_or_overwriting(self):
        path = self.folder / "diagram.png"
        with Project.new() as project, project.edit() as draft:
            original = project.revision
            draft.main.input("Wide", (-120, 100))
            draft.main.output("Y", (600, 100))
            revision = draft.revision
            info = draft.picture(path)
            self.assertEqual((info["revision"], info["circuit"]), (revision, "main"))
            self.assertTrue(info["complete"])
            self.assertLessEqual(info["x"], -120)
            self.assertGreaterEqual(info["x"] + info["width"], 600)
            png = path.read_bytes()
            self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertNotIn("png", info)
            draft.main.pin("Wide").update(label="Changed")
            with self.assertRaises(FileExistsError):
                draft.picture(path)
            self.assertEqual(path.read_bytes(), png)
            self.assertEqual(project.revision, original)
            self.assertFalse(project.main.components)
        with self.assertRaises(SDKError) as error:
            draft.picture(self.folder / "closed.png")
        self.assertEqual(error.exception.code, "CLOSED")
        self.assertEqual(list(self.folder.iterdir()), [path])

    def test_measured_preview_checks_sheet_source_revision_and_actual_outputs(self):
        source = self.folder / "original.circ"
        with Project.new() as project, project.edit() as draft:
            cell = draft.add_circuit("Unit")
            cell.connect(cell.input("A", (50, 80)), cell.output("Y", (260, 80)))
            project.apply(draft)
            project.save(source)
        before = source.read_bytes()
        with Project.open(source) as project, project.edit() as draft, project.edit() as twin:
            cell = draft.circuit("Unit")
            low, high = Vectors([
                dict(inputs={"A": bit}, expected={"Y": 0}) for bit in (0, 1)
            ]).check(cell).rows
            self.assertEqual(high.status, "failed")
            # A failing expectation is still measurable. Draw the real output.
            zero = self.folder / "zero.png"
            one = self.folder / "one.png"
            self.assertEqual(draft.picture(zero, row=low)["circuit"], "Unit")
            self.assertEqual(draft.picture(one, circuit=cell, row=high)["circuit"], "Unit")
            self.assertNotEqual(one.read_bytes(), zero.read_bytes())
            rejected = self.folder / "rejected.png"
            with self.assertRaises(ValueError):
                draft.picture(rejected, circuit="main", row=low)
            with self.assertRaises(SDKError):
                draft.picture(rejected, row=replace(high, inputs={"A": 0}))
            self.assertEqual(twin.revision, draft.revision)
            with self.assertRaises(SDKError) as error:
                twin.picture(rejected, row=low)
            self.assertEqual(error.exception.code, "STALE_REVISION")
            cell.pin("Y").update(label="Z")
            with self.assertRaises(SDKError) as error:
                draft.picture(rejected, row=low)
            self.assertEqual(error.exception.code, "STALE_REVISION")
            self.assertFalse(rejected.exists())
            self.assertFalse(project.dirty)
        self.assertEqual(source.read_bytes(), before)
