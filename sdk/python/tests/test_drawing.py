"""Explicit drawing batches are atomic and use the existing wire rules."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch
from vibelogisim import Project, SDKError


def fork(c):
    c.input("D", (10,100), width=4)
    c.connect((10,100),(240,100))
    c.output("A", (240,100), width=4)
    c.connect((90,100),(90,190),(240,190))
    c.output("B", (240,190), width=4)


class DrawingTests(TestCase):
    def test_one_round_trip_same_endpoints(self):
        with TemporaryDirectory() as root:
            target = Path(root) / "draft.circ"
            with Project.new() as p, p.edit() as d:
                first = d.add_circuit("Reference")
                fork(first)
                top = d.main
                with patch.object(d, "_request", wraps=d._request) as request:
                    with top.draw() as b:
                        fork(b)
                        self.assertFalse(top.components)
                    self.assertEqual(request.call_count, 1)
                with self.assertRaises(SDKError):
                    b.input("B2", (100,200))
                self.assertEqual([(w.start,w.end) for w in top.wires],
                                 [(w.start,w.end) for w in first.wires])
                for name in "AB":
                    self.assertTrue(top.same_net(top.pin("D").out, top.pin(name)[0]))
                p.apply(d)
                p.undo()
                self.assertFalse(p.main.components)
                p.redo()
                p.save(target)
            with Project.open(target) as p, p.simulate() as s:
                for word in range(16):
                    s.set(D=word)
                    self.assertEqual([s.read("A"),s.read("B")], [word]*2)

    def test_bad_batch_keeps_every_previous_change(self):
        with Project.new() as p,p.edit() as d:
            pin = d.main.input("A", (100,100))
            top=d.main
            cell=d.add_circuit("Cell")
            with top.draw() as b:
                b.place(cell,(350,200))
            rev=d.revision
            for invalid in (
                lambda b:b.input("A",(0,0)),
                lambda b:b.place("Pin",(100,100),library="#Wiring"),
                lambda b:b.place("Typo",(120,100),library="#Wiring"),
                lambda b:b.connect((10,100),(30,170)),
                lambda b:b.place(top,(100,200)),
                lambda b:b.place("Pin",(140,100),library="#Wiring",vibeMouse="{}"),
            ):
                with self.assertRaises(SDKError):
                    with top.draw() as b:
                        b.output("Y",(220,100))
                        b.connect((100,100),(220,100))
                        invalid(b)
                self.assertEqual(rev,d.revision)
            with cell.draw() as b:
                b.input("D",(140,100))
            self.assertNotEqual(rev, d.revision)
            self.assertEqual(top.one("Cell")["D"].width, 1)
            rev = d.revision
            with self.assertRaises(SDKError):
                with cell.draw() as b:
                    b.place(top,(300,90))
            self.assertEqual(rev,d.revision)
            self.assertEqual(1,pin.width)
            with self.assertRaisesRegex(SDKError, "during the drawing batch"):
                with top.draw() as b:
                    b.output("Y",(220,100))
                    top.input("extra",(70,300))
            self.assertFalse(top.find("Pin",label="Y"))
            self.assertEqual(top.pin("extra").location,(70,300))
            with self.assertRaises(SDKError):
                with p.main.draw():
                    pass

    def test_ordered_gestures_keep_crossings_separate(self):
        with Project.new() as p,p.edit() as d:
            with d.main.draw() as b:
                b.input("L", (-70,0))
                b.output("R", (70,0))
                b.input("T", (0,-70))
                b.output("B", (0,70))
                b.connect((-70,0),(70,0))
                b.connect((0,-70),(0,70))
            pin=d.main.pin
            self.assertFalse(d.main.same_net(pin("T").out,pin("L").out))
            with d.simulate() as s:
                for a,b in ((0,1),(1,0)):
                    s.set(T=a,L=b)
                    self.assertEqual((s.read("B"),s.read("R")),(a,b))
