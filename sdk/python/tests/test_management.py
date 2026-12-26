from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "inverter.circ"


class Management(unittest.TestCase):
    def test_definition_lifetime(self):
        with Project.new() as p, p.edit() as d:
            old = d.add_circuit("Cell")
            old.input("A", (100, 100))
            d.main.place(old, (100, 100))
            d.set_main(old)
            renamed = d.rename_circuit(old, "Stage")
            self.assertEqual(d.main, renamed)
            d.circuit("main").one("Stage")
            before = d.revision
            with self.assertRaises(SDKError):
                d.delete_circuit(renamed)
            self.assertEqual(d.revision, before)
            other = d.add_circuit("Cell")
            self.assertNotEqual(old, other)
            with self.assertRaises(SDKError):
                d.set_main(old)
            d.delete_circuit(other)
            p.apply(d)
            self.assertEqual(p.main.name, "Stage")
            p.undo()
            self.assertEqual(len(p.circuits), 1)
            p.redo()
            p.circuit("main").one("Stage")

    def test_builtin_atomic(self):
        with Project.open(EXAMPLE) as p, p.edit() as d:
            before = d.source()
            with self.assertRaises(SDKError):
                d.main.place("Unknown", (600, 100), library="#Memory")
            self.assertEqual(before, d.source())
            d.main.place("RAM", (600, 100), library="#Memory")
            self.assertIn("#Memory", d.libraries.values())
            self.assertEqual(d.add_library("#Arithmetic"), "#Arithmetic")
            p.apply(d)
            p.undo()
            self.assertNotIn("#Memory", p.libraries.values())

    def test_link_is_bound_through_undo(self):
        with TemporaryDirectory() as td:
            f = Path(td) / "lib.circ"
            f.write_text(EXAMPLE.read_text().replace('"main"', '"Inverter"'))
            root = f.with_name("top.circ")
            with Project.new() as p:
                p.save(root)
                with p.edit() as d:
                    before = d.revision
                    with self.assertRaises(SDKError):
                        d.link_library("lib.circ")
                    self.assertEqual(before, d.revision)
                    desc = d.link_library(f, trust_libraries=True)
                    self.assertEqual(desc, "file#lib.circ")
                    d.main.place("Inverter", (200, 100), library=desc)
                    p.apply(d)
                bound = p.dependencies
                p.undo()
                self.assertNotEqual(p.dependencies, bound)
                p.redo()
                self.assertEqual(p.dependencies, bound)
                p.save()
                p.undo()
                before = p.revision
                f.write_text(f.read_text().replace("NOT Gate", "Buffer"))
                with self.assertRaises(SDKError):
                    p.redo()
                self.assertEqual(before, p.revision)
                self.assertNotIn(desc, p.libraries.values())
            with Project.open(root, trust_libraries=True) as reopened:
                reopened.main.one("Inverter")
