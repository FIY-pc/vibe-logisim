"""Adding a consumer must preserve the original drawing and digital nets."""
from pathlib import Path
import unittest

from vibelogisim import Project, SDKError


EXAMPLE = Path(__file__).resolve().parents[1] / 'examples' / 'inverter.circ'


class Construction(unittest.TestCase):
    def test_tap_and_preserve(self):
        with Project.open(EXAMPLE) as p, p.edit() as draft:
            c = draft.main
            old = c.snapshot()
            source = c.signal("A")
            self.assertEqual(source, c.pin("A")[0])
            self.assertEqual(c.signal("Y").component, c.one("NOT Gate"))
            self.assertEqual(len(source.wires), 1)
            self.assertEqual(len(source.component.bounds), 4)
            target = c.output("Copy", (280, 180))
            revision = draft.revision
            for tap in [(240, 100), (130, 110)]:
                with self.assertRaises(SDKError):
                    c.connect(source, target, tap=tap)
                self.assertEqual(draft.revision, revision)
            with self.assertRaises(SDKError):
                c.connect(p.main.signal("A"), target)
            c.connect(source, target, tap=(130, 100), via=[(130, 180)])
            self.assertTrue(c.same_net(source, target))
            self.assertEqual(c.signal("Copy"), source)
            self.assertEqual(len(source.wires), 4)
            self.assertEqual(len(c.signal("Y").wires), 1)
            old.assert_preserved(c)
            with draft.simulate() as sim:
                for a in (0, 1):
                    row = sim.set(A=a)
                    self.assertEqual(row.read("Copy"), a)
                    self.assertEqual(row.read("Y"), 1 - a)

    def test_unresolved_and_added_driver(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            a = c.input("A", (-140, 100))
            y = c.output("Y", (140, 100))
            with self.assertRaises(SDKError):
                c.signal("Y")
            c.connect(a, y)
            before = c.snapshot()
            other = c.input("B", (-140, 180))
            c.wire(other.location, (0, 180), (0, 100))
            with self.assertRaises(SDKError):
                before.assert_preserved(c)
            with self.assertRaises(SDKError):
                c.signal("Y")

    def test_reject_change_to_old_parts_or_routes(self):
        for change in ("rename", "remove", "short"):
            with self.subTest(change=change), Project.open(EXAMPLE) as p, p.edit() as d:
                c = d.main
                before = c.snapshot()
                if change == "rename":
                    c.pin("A").update(label="Renamed")
                elif change == "remove":
                    c.remove(c.wires[0])
                else:
                    c.wire((130, 100), (130, 160), (230, 160), (230, 100))
                with self.assertRaises(SDKError):
                    before.assert_preserved(c)

    def test_assembled_word_bit_order_and_real_takeoff(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            high = c.input("High", (80, 50))
            low = c.input("Low", (80, 220))
            out = c.output("Data", (480, 160), width=2)
            split = c.place("Splitter", (300, 160), library="#Wiring", appear="center",
                            fanout="2", incoming="2", facing="west", bit0="1", bit1="0")
            for index, source in enumerate((high, low)):
                x, y = split.branch(index).location
                c.wire(source.location, (180, source.location[1]), (180, y), (x, y))
            c.wire(split["trunk"].location, out.location)
            self.assertEqual(c.signal("Data", bit=0), low)
            self.assertEqual(c.signal("Data", bit=1), high)
            self.assertEqual(c.signal("Data"), split["trunk"])
            with self.assertRaises(IndexError):
                c.signal("Data", bit=2)
            with self.assertRaises(SDKError):
                c.signal("Absent")

    def test_no_implicit_splitter_or_crossing(self):
        with Project.new() as p, p.edit() as draft:
            c = draft.main
            line = c.input("A", (60, 100), width=4)
            c.wire(line.location, (360, 100))
            c.wire((140, 50), (140, 200))
            self.assertEqual(len(line.wires), 1)
            with self.assertRaises(SDKError):
                c.signal("A", bit=1)
            self.assertEqual(len(c.components), 1)

    def test_old_unsplit_tee_excludes_unconnected_crossing(self):
        from types import SimpleNamespace
        from vibelogisim._terminals import _trace

        def segment(key, a, b):
            return {"wireId": key, "from": dict(x=a[0], y=a[1]), "to": dict(x=b[0], y=b[1])}
        info = dict(components=[], wires=[
            segment("main", (200, 100), (0, 100)),
            segment("branch", (50, 200), (50, 100)),
            segment("other", (150, 0), (150, 200)),
        ])
        port = SimpleNamespace(location=(50, 200), circuit=SimpleNamespace(_info=info),
                               _check=lambda: None)
        keys, positions = _trace(port)
        self.assertEqual(keys, {"main", "branch"})
        self.assertIn((0, 100), positions)
        self.assertNotIn((150, 100), positions)
