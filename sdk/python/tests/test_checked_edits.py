"""Validated edits preserve opaque source and never leak a failed candidate."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError


class CheckedEdits(unittest.TestCase):
    def test_placement_keeps_local_names_and_library_descriptors_distinct(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            before = draft.revision
            for kind, library, code, hint in (
                ("Adder", None, "NOT_FOUND", "No local circuit named"),
                ("Adder", "Arithmetic", "NOT_FOUND", "library='#Arithmetic'"),
                ("Adder", "#arithmetic", "INVALID_REQUEST", "Unknown built-in library"),
                ("Gate", "custom.jar", "NOT_FOUND", "project.libraries"),
                (c.name, None, "REFERENCE", "cannot contain itself"),
            ):
                with self.subTest(kind=kind, library=library):
                    with self.assertRaises(SDKError) as caught:
                        c.place(kind, (300, 100), library=library)
                    self.assertEqual(caught.exception.code, code)
                    self.assertIn(hint, str(caught.exception))
                    self.assertEqual(draft.revision, before)

            with self.assertRaisesRegex(SDKError, "No local circuit named"):
                with c.draw() as batch:
                    batch.place("Adder", (300, 100))
            self.assertEqual(draft.revision, before)

            # A local name is never silently resolved to a built-in part.
            cell = draft.add_circuit("Adder")
            cell.input("A", (80, 80))
            local = c.place("Adder", (300, 100))
            self.assertEqual(local.origin, "local")
            self.assertEqual(local.inside.name, "Adder")
            part = c.place("Adder", (500, 100), library="#Arithmetic", width="4")
            self.assertEqual(part.origin, "builtIn")
            self.assertEqual(part[0].width, 4)

    def test_existing_opaque_field_survives_but_cannot_be_written(self):
        with TemporaryDirectory() as td:
            path = Path(td) / "original.circ"
            field = '<a name="future-field" val="keep"/>'
            path.write_text(f"""<project source="2.16.2.2" version="1.0">
                <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
                <main name="main"/><circuit name="main">
                <comp lib="4" name="Register" loc="(200,100)">
                    {field}<a name="width" val="8"/>
                </comp></circuit></project>""", encoding="utf-8")
            with Project.open(path) as p, p.edit() as d:
                c = d.main
                r = c.one("Register")
                source = d.source()
                fields = r.properties()
                self.assertNotIn("future-field", fields)
                self.assertTrue(fields["width"]["editable"])
                self.assertEqual(fields["width"]["value"], "8")
                self.assertIn("17", fields["width"]["choices"])
                self.assertIn("rising", fields["trigger"]["choices"])
                self.assertEqual(source, d.source())
                for bad in [dict(widht="17"), {"future-field": "change"}, dict(width="n/a"),
                            dict(width="17", widht="17"), dict(displayDefinition="{}")]:
                    with self.assertRaises(SDKError):
                        r.update(**bad)
                    self.assertEqual(source, d.source())
                with self.assertRaisesRegex(SDKError, "widht"):
                    c.place("Register", (400,100), library="#Memory", widht="4")
                with self.assertRaisesRegex(SDKError, "widht"):
                    with c.draw() as drawing:
                        drawing.input("A", (60,100))
                        drawing.place("Register", (400,100), library="#Memory", widht="4")
                self.assertEqual(source, d.source())
                r.update(width="17")
                self.assertEqual(r.properties()["width"]["value"], "17")
                self.assertEqual(r["d"].width, 17)
                self.assertIn(field, d.source())
                p.apply(d)
                p.save()
            with Project.open(path) as p:
                self.assertEqual(p.main.one("Register")["d"].width, 17)
                self.assertIn(field, p.source())

    def test_move_multi_selection_and_undo(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            x = c.input("A", (50,100))
            y = c.output("Y", (360,100))
            gate = c.place("NOT Gate", (220,100), library="#Gates")
            c.connect(x, gate.inputs[0])
            c.connect(gate.out, y)
            p.apply(d)
            start = p.source()
            with p.edit() as change:
                c = change.main
                gate = c.one("NOT Gate")
                with self.assertRaises(SDKError):
                    gate.move((160,0))
                self.assertEqual(change.source(), start)
                moved = gate.move((0,60))
                self.assertTrue(c.same_net(moved.inputs[0], c.pin("A")[0]))
                self.assertTrue(c.same_net(moved.out, c.pin("Y")[0]))
                with self.assertRaises(SDKError):
                    gate.move((0,10))
                c.move([moved, c.pin("A")], (0,60))
                self.assertEqual(c.one("NOT Gate").location, (220,220))
                with change.simulate() as run:
                    self.assertEqual([run.set(A=i).read("Y") for i in [0,1]], [1,0])
                p.apply(change)
            p.undo()
            self.assertEqual(p.source(), start)
            p.redo()
            self.assertEqual(p.main.one("NOT Gate").location, (220,220))

    def test_explicit_detach_and_conflicting_batch(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            start = d.source()
            with self.assertRaises(SDKError):
                with c.draw() as batch:
                    batch.input("A", (100,100))
                    batch.place("Constant", (100,100), library="#Wiring")
            self.assertEqual(d.source(), start)
            a = c.input("A", (50,100))
            y = c.output("Y", (360,100))
            gate = c.place("NOT Gate", (220,100), library="#Gates")
            c.connect(a, gate.inputs[0])
            c.connect(gate.out, y)
            wires = [(w.start, w.end) for w in c.wires]
            moved = gate.move((0,60), detach=True)
            self.assertEqual(wires, [(w.start, w.end) for w in c.wires])
            self.assertFalse(c.same_net(moved.inputs[0], a))
            self.assertFalse(c.same_net(moved.out, y))
