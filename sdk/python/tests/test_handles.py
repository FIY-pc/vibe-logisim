"""References obtained by following connections can be compared directly."""
import unittest

from vibelogisim import Project, SDKError


class HandleTests(unittest.TestCase):
    def test_endpoints_and_hierarchical_selections_have_identity(self):
        with Project.new() as p, p.edit() as d:
            inverter = d.add_circuit("Invert")
            source = inverter.input("A", (90, 100))
            output = inverter.output("Y", (270, 100))
            gate = inverter.place("NOT Gate", (180, 100), library="#Gates")
            inverter.connect(source, gate.inputs[0])
            inverter.connect(gate.out, output)
            self.assertEqual(output.source, gate.out)
            self.assertNotEqual(output, gate.out)
            self.assertEqual({output.source: 1}[gate.out], 1)
            self.assertEqual(inverter.wires, d.circuit("Invert").wires)
            a = d.main.place(inverter, (160, 100), label="First")
            b = d.main.place(inverter, (160, 200), label="Second")
            self.assertEqual(a.definition, b.definition)
            self.assertEqual(a.definition, inverter)
            self.assertNotEqual(a.inside, b.inside)
            self.assertNotEqual(a.inside, inverter)
            here = a.inside.one("NOT Gate").out
            there = b.inside.one("NOT Gate").out
            self.assertEqual(here, d.main.one(label="First").inside.one("NOT Gate").out)
            self.assertEqual(len({here, there, gate.out}), 3)
            self.assertNotEqual(here[0], there[0])
            p.apply(d)
            self.assertNotEqual(a, p.main.one(label="First"))
            with p.edit() as other:
                self.assertNotEqual(p.main, other.main)
                self.assertNotEqual(p.main.one(label="First"), other.main.one(label="First"))

    def test_hashes_are_stable_and_deleted_parts_are_never_resurrected(self):
        with Project.new() as p, p.edit() as d:
            a = d.main.input("A", (50, 100))
            part = a.component
            names = {a: "A", part: "part"}
            d.main.output("Y", (250, 100))
            self.assertEqual(names[d.main.pin("A")[0]], "A")
            part.update(label="D")
            self.assertEqual(names[d.main.pin("D")], "part")
            self.assertNotEqual(a, d.main.pin("D")[0])
            self.assertEqual(names[a], "A")
            d.main.remove(part)
            b = d.main.input("A", (50, 100))
            self.assertNotEqual(a, b)
            self.assertNotEqual(part, b.component)
            self.assertEqual(names[part], "part")
            with self.assertRaises(SDKError):
                _ = a.net_ids
