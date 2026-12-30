"""Pin drawings are tied to the file's actual components and parent wiring."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from compatibility_readers import readers
from vibelogisim import Project, SDKError

SHAPES = [
    dict(tag="rect", x=100, y=100, width=120, height=80, stroke="#254378", fill="#eff4fa"),
    {"tag":"text", "x":160, "y":144, "text":"A & B", "font-size":13, "text-anchor":"middle"},
]


class SymbolTests(unittest.TestCase):
    def test_define_before_placement_preserve_parent_later(self):
        with TemporaryDirectory() as root:
            for source in readers("2.15.0.2", "2.16.2.2"):
                path = Path(root) / "device.circ"
                path.write_text(f"""<project source="{source}" version="1.0">
                    <lib desc="#Wiring" name="0"/><!-- unmoved -->
                    <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
                with Project.open(path) as p, p.edit() as d:
                    cell = d.add_circuit("Cell")
                    data = cell.input("D", (70, 120), width=4)
                    q = cell.output("Q", (220, 120), width=4)
                    cell.connect(data, q)
                    ports = {data: (100,140), "Q": (220,140)}
                    with self.assertRaises(SDKError):
                        cell.set_symbol(ports={"D": (100, 140)}, shapes=SHAPES)
                    cell.set_symbol(ports=ports, shapes=SHAPES, anchor=(100,140))
                    self.assertEqual(cell.symbol["anchor"], (100,140))
                    self.assertFalse(cell.symbol["default"])
                    self.assertEqual(cell.symbol["shapes"][1]["text"], "A & B")
                    rev = d.revision
                    cell.set_symbol(ports=ports, shapes=SHAPES, anchor=(100,140))
                    self.assertEqual(rev, d.revision)
                    inst = d.main.place(cell, (300,200))
                    self.assertEqual(inst["D"].location, (300,200))
                    self.assertEqual(inst["Q"].location, (420,200))
                    d.main.connect(d.main.input("A",(180,200),width=4), inst["D"])
                    d.main.connect(inst["Q"], d.main.output("Y",(540,200),width=4))
                    old_q = inst["Q"]
                    cell.set_symbol(ports={"D": (100,140), "Q": (210,140)}, shapes=SHAPES, anchor=(100,140))
                    with self.assertRaises(SDKError) as raised:
                        d.main.same_net(old_q, d.main.pin("Y")[0])
                    self.assertEqual(raised.exception.code, "STALE_REVISION")
                    self.assertEqual(inst["Q"].location, (410,200))
                    self.assertTrue(d.main.same_net(inst["Q"], d.main.pin("Y")[0]))
                    before=d.revision
                    for bad in (
                        {"D": (100,141), "Q": (220,140)},
                        {"D": (100,140), "Q": (100,140)},
                    ):
                        with self.assertRaises(SDKError):
                            cell.set_symbol(ports=bad,shapes=SHAPES,anchor=(100,140))
                        self.assertEqual(before,d.revision)
                    with self.assertRaises(SDKError):
                        cell.set_symbol(ports=ports, shapes=[{"tag":"script"}])
                    with self.assertRaises(SDKError):
                        cell.set_symbol(ports={d.main.pin("A"):(100,140),q:(220,140)},shapes=SHAPES)
                    cell.set_symbol(ports=ports, shapes=[SHAPES[0], dict(SHAPES[1],text="送出")], anchor=(100,140))
                    p.apply(d)
                    p.save()
                self.assertIn("<!-- unmoved -->",path.read_text(encoding="utf-8"))
                with Project.open(path) as p, p.simulate() as sim:
                    self.assertEqual(p.circuit("Cell").symbol["shapes"][1]["text"], "送出")
                    self.assertEqual([sim.set(A=v).read("Y") for v in range(16)],list(range(16)))

    def test_body_collision_in_another_parent_aborts_every_wire_change(self):
        with Project.new() as p, p.edit() as d:
            cell = d.add_circuit("Link")
            cell.connect(cell.input("D", (70,120)), cell.output("Q", (220,120)))
            cell.set_symbol({"D": (100,140), "Q": (220,140)}, shapes=SHAPES, anchor=(100,140))
            sibling = d.add_circuit("Sibling")
            for parent in (d.main, sibling):
                part = parent.place(cell, (300,200))
                parent.connect(parent.input("A",(180,200)), part["D"])
                parent.connect(part["Q"], parent.output("Y",(540,200)))
            sibling.place("Register", (380,320), library="#Memory", width="8")
            original = d.source()
            for x in (220, 210):
                with self.assertRaisesRegex(SDKError, "Sibling"):
                    cell.set_symbol({"D": (100,140), "Q": (x,140)}, anchor=(100,140),
                                    shapes=[dict(SHAPES[0], height=200)])
                self.assertEqual(original, d.source())
            cell.set_symbol({"D": (100,140), "Q": (210,140)}, shapes=SHAPES, anchor=(100,140))
            for parent in (d.main, sibling):
                part = parent.one("Link")
                self.assertEqual(part["Q"].location, (410,200))
                self.assertTrue(parent.same_net(part["Q"], parent.pin("Y")[0]))
                self.assertTrue(parent.same_net(part["D"], parent.pin("A")[0]))
