"""Move one driver before an existing fan-out without turning a new input into a load."""
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError


def selector(c, width=4):
    return c.place("Multiplexer", (220, 300), library="#Plexers",
                   width=str(width), select="1", enable="false")


def loads(port):
    return {item.port.component.label: item.bits for item in port.loads}


class OutputBranchTests(unittest.TestCase):
    def test_partial_loads_and_existing_fork_survive_reopen(self):
        whole = tuple((i, i) for i in range(4))
        expected = {"W": whole, "Even": ((0, 0), (2, 1)), "Odd": ((1, 0), (3, 1))}
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "fanout.circ"
            with Project.new() as p:
                with p.edit() as d:
                    c = d.main
                    src = c.input("A", (80, 160), width=4)
                    spl = c.place("Splitter", (300, 160), library="#Wiring", appear="center",
                                  fanout="2", incoming="4", facing="east",
                                  bit0="0", bit1="1", bit2="0", bit3="1")
                    w = c.output("W", (450, 90), width=4)
                    even = c.output("Even", (460, 150), width=2)
                    odd = c.output("Odd", (460, 220), width=2)
                    c.connect(src.location, spl["trunk"].location)
                    c.connect((230, 160), (230, 90), w.location)
                    c.connect(spl.branch(0).location, even.location)
                    c.connect(spl.branch(1).location, (420, 160), (420, 220), odd.location)
                    self.assertEqual(loads(src), expected)
                    self.assertEqual(w.source.component.label, "A")
                    self.assertEqual(even.drivers[0].bits, ((0, 0), (1, 2)))
                    with self.assertRaises(SDKError):
                        _ = even.source
                    p.apply(d)

                with p.edit() as d:
                    c = d.main
                    src = c.pin("A")[0]
                    old = src.loads
                    mux = selector(c)
                    c.insert_after(src, entry=mux[0], output=mux.out)
                    self.assertEqual(loads(mux.out), expected)
                    self.assertEqual([(i.port.component.id, i.port.index, i.bits) for i in src.loads],
                                     [(mux.id, 0, whole)])
                    self.assertEqual({i.port.component.label: i.bits for i in old}, expected)
                    c.connect(c.input("B", (90, 360), width=4), mux[1])
                    c.connect(c.input("Select", (180, 380)), mux[2])
                    p.apply(d)
                p.undo()
                self.assertEqual(loads(p.main.pin("A")[0]), expected)
                p.redo()
                p.save(path)
            with Project.open(path) as p, p.simulate() as r:
                mux = p.main.one("Multiplexer")
                self.assertEqual(loads(mux.out), expected)
                for a, select in product(range(16), range(2)):
                    b = 15 - a
                    sample = r.set(A=a, B=b, Select=select)
                    v = b if select else a
                    self.assertEqual(sample.read("W"), v)
                    self.assertEqual(sample.read("Even"), (v & 1) | ((v >> 1) & 2))
                    self.assertEqual(sample.read("Odd"), ((v >> 1) & 1) | ((v >> 2) & 2))

    def test_reject_preconnected_feedback_width_mismatch_and_shared_source(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = c.input("A", (80, 80), width=4)
            y = c.output("Y", (400, 80), width=4)
            c.connect(a, y)
            mux = selector(c)
            wrong = c.place("NOT Gate", (290, 240), library="#Gates")

            def reject(part):
                revision = d.revision
                with self.assertRaises(SDKError) as caught:
                    c.insert_after(a, entry=part.inputs[0], output=part.out)
                self.assertEqual(caught.exception.code, "REWIRE")
                self.assertEqual(revision, d.revision)
                self.assertTrue(c.same_net(a, y))

            reject(wrong)
            c.connect(a, mux[1])
            reject(mux)
            self.assertTrue(c.same_net(a, mux[1]))
            b = c.input("B", (80, 140), width=4)
            c.connect(b.location, (110, 140), (110, 80))
            self.assertEqual({link.port.component.label for link in y.drivers}, {"A", "B"})
            with self.assertRaises(SDKError):
                _ = y.source
            reject(c.place("NOT Gate", (300, 400), library="#Gates", width="4"))

    def test_bidirectional_ram_and_input_are_not_interchangeable(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            ram = c.place("RAM", (500, 500), library="#Memory")
            self.assertEqual(ram[0].direction, "inout")
            for query in ("loads", "drivers", "source"):
                with self.assertRaises(SDKError) as caught:
                    getattr(ram[0], query)
                self.assertEqual(caught.exception.code, "UNRESOLVED")
            mux = selector(c, 8)
            revision = d.revision
            with self.assertRaises(SDKError) as caught:
                c.insert_after(ram[0], entry=mux[0], output=mux.out)
            self.assertEqual(caught.exception.code, "REWIRE")
            self.assertEqual(d.revision, revision)
