"""Public API checks against a real document, native observations and simulation."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from vibelogisim import Project, SDKError


class CompositionTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "units.circ"

    def reject(self, doc, code, operation):
        revision = doc.revision
        with self.assertRaises(SDKError) as caught:
            operation()
        self.assertEqual(code, caught.exception.code)
        self.assertEqual(revision, doc.revision)

    def test_draft_deltas_match_a_full_read_and_keep_ports_separate_from_nets(self):
        with Project.new() as project, project.edit() as draft:
            cell = draft.add_circuit("Cell")
            a = cell.input("A", (60, 80))
            y = cell.output("Y", (260, 80))
            cell.connect(a, y)
            top = draft.main
            src = top.input("Source", (60, 100))
            dest = top.output("Destination", (460, 100))
            unit = top.place(cell, (260, 100), label="Unit")
            top.connect(src, unit["A"])
            top.connect(unit["Y"], dest)
            # Cached placement terminals have no network data. Ask for the
            # real nets after both wires have changed the revision.
            self.assertTrue(top.same_net(src, unit["A"]))
            self.assertTrue(top.same_net(unit["Y"], dest))
            spare = top.input("Spare", (60, 180))
            front = top.pin("Source")
            front.update(label="D")
            top.remove(spare.component)
            unit.specialize("Separate")
            expected = draft._view["circuits"]
            project.apply(draft)
            self.assertEqual(expected, project._view["circuits"])
            project.save(self.path)
        with Project.open(self.path) as received:
            self.assertEqual(expected, received._view["circuits"])
            with received.simulate() as run:
                for value in (0, 1, 0):
                    self.assertEqual(value, run.set(D=value).read("Destination"))

    def test_endpoints_survive_placement_and_rebind_to_current_nets(self):
        with Project.new() as project, project.edit() as d:
            c = d.main
            a = c.input("A", (60, 80), width=4)
            a0 = a[0]
            b = c.input("B", (60, 180), width=4)
            flag = c.input("Flag", (60, 260))
            y = c.output("Y", (260, 80), width=4)
            self.assertFalse(c.same_net(a, y))
            self.reject(d, "REWIRE", lambda: c.connect(flag, y))
            self.reject(d, "REWIRE", lambda: c.connect(y, a))
            c.connect(a, y)
            self.assertTrue(c.same_net(a, y))
            wire = c.wires[0]
            self.reject(d, "REWIRE", lambda: c.connect(b, y))
            wired = d.revision
            c.connect(a, y)
            c.replace_input(y, a)
            self.assertEqual(wired, d.revision)
            self.assertEqual(c.wires[0].id, wire.id)
            c.replace_input(y, b)
            self.reject(d, "STALE_REVISION", lambda: c.remove(wire))
            self.assertTrue(c.same_net(b, y))
            self.assertFalse(c.same_net(a, y))
            self.assertEqual(["A"], [x.port.component.label for x in a0.contacts])
            with d.simulate(drives={"src": b}, observe={"out": y}) as sim:
                self.assertEqual(11, sim.set(src=11).read("out"))
            b.component.update(label="Data")
            self.assertEqual("Data", b.component.label)
            self.reject(d, "STALE_REVISION", lambda: c.same_net(b, y))
            self.assertTrue(c.same_net(b.component.out, y))

    def test_no_resurrection_at_the_same_anchor_or_after_undo(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            pin = c.input("A", (60, 80)).component
            self.reject(d, "OBSERVATION", lambda: c.place("NoSuchGate", (200, 80), library="#Gates"))
            self.reject(d, "AMBIGUOUS", lambda: c.input("B", (60, 80)))
            self.reject(d, "INVALID_REQUEST", lambda: c.input("A", (80, 80)))
            c.remove(pin)
            c.input("A", (60, 80))
            self.reject(d, "STALE_REVISION", lambda: pin.update(label="wrong"))
            p.apply(d)
            saved_pin = p.main.pin("A")
            p.undo()
            p.redo()
            self.reject(p, "STALE_REVISION", lambda: saved_pin.out)
            self.assertEqual("A", p.main.pin("A").label)

    def test_display_placement_can_introduce_its_own_definition(self):
        with Project.new() as p, p.edit() as d:
            screen = d.main.place("VibeDisplay_0", (100, 100), displayDefinition=(
                '{"version":1,"size":[180,100],"inputs":[],"update":"live","layers":[]}'))
            self.assertEqual(screen.definition.name, "VibeDisplay_0")
            self.reject(d, "INVALID_COMMAND", lambda: screen.specialize("ScreenCopy"))

    def test_nested_definition_and_wrong_scope(self):
        with Project.new() as p, p.edit() as d, p.edit() as sibling:
            bottom = d.add_circuit("Cell")
            port = bottom.input("D", (50, 50))
            middle = d.add_circuit("Row")
            middle.place(bottom, (200, 80))
            top = d.main.place(middle, (300, 100))
            instance = top.inside.one("Cell")
            self.reject(d, "REFERENCE", lambda: instance.inside.pin("D").specialize("Separate"))
            self.reject(d, "REFERENCE", lambda: bottom.place(d.main, (260, 80)))
            self.reject(d, "REFERENCE", lambda: d.main.place(top.inside, (350, 80)))
            self.reject(sibling, "REFERENCE", lambda: sibling.main.place(bottom, (110, 80)))
            self.reject(d, "REFERENCE", lambda: middle.connect(port, instance["D"]))
            self.reject(d, "NOT_FOUND", lambda: middle.place("Missing", (210, 80)))
            self.assertEqual(instance.definition.name, bottom.name)
            d.main.remove(top)
            d.main.place(middle, (300, 100))
            self.reject(d, "STALE_REVISION", lambda: instance.inside)

    def test_parent_interfaces_never_change_by_accident(self):
        with Project.new() as p, p.edit() as d:
            c = d.add_circuit("Buffer")
            c.connect(c.input("A", (60, 90)), c.output("Y", (220, 90)))
            a = d.main.input("In", (60, 80))
            part = d.main.place(c, (250, 80))
            d.main.place(c, (250, 170))
            y = d.main.output("Out", (400, 80))
            d.main.connect(a, part["A"])
            old = part["Y"]
            d.main.connect(old, y)
            q = c.pin("Y")
            self.reject(d, "INTERFACE", lambda: c.remove(q))
            self.reject(d, "INTERFACE", lambda: q.update(width="4"))
            self.reject(d, "INTERFACE", lambda: q.update(output="false"))
            c.input("More", (60, 170))
            self.reject(d, "STALE_REVISION", lambda: d.main.same_net(old, y))
            self.assertTrue(d.main.same_net(a, part["A"]))
            self.assertFalse(d.main.same_net(a, part["More"]))
            old = part["Y"]
            self.assertTrue(d.main.same_net(old, y))
            q.update(label="Z")
            self.reject(d, "STALE_REVISION", lambda: d.main.same_net(old, y))
            self.assertTrue(d.main.same_net(part["Z"], y))
            with d.simulate() as s:
                for i in [1, 0]:
                    self.assertEqual(i, s.set(In=i).read("Out"))

    def test_shared_definition_then_change_one_site(self):
        # A 2.15 file permits an independent check with both engines.
        self.path.write_text("""<project source="2.15.0.2" version="1.0">
            <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
            <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
        with Project.open(self.path) as p, p.edit() as d:
            cell = d.add_circuit("Reg")
            value = cell.input("D", (70, 100), width=4)
            clk = cell.input("Clock", (70, 160))
            q = cell.output("Q", (350, 100), width=4)
            r = cell.place("Register", (230, 100), library="#Memory",
                           width="4", trigger="rising", Select="low")
            cell.connect(value, r["d"])
            cell.connect(r.out, q)
            cell.connect(clk, r["clock"])
            top = d.main
            clock = top.input("Clock", (70, 50))
            for name, y in (("A", 100), ("B", 220)):
                pin = top.input(name, (70, y), width=4)
                unit = top.place(cell, (300, y), label=name)
                out = top.output("Q" + name, (480, y), width=4)
                top.connect(pin, unit["D"])
                top.connect(unit["Q"], out)
                top.connect(clock, unit["Clock"])
            p.apply(d)
            p.save()
        original = self.path.read_bytes()

        def check(doc, split):
            for engine in ("rust", "compatibility"):
                with doc.simulate(engine=engine) as s:
                    s.set(A=6, B=10, Clock=0)
                    rise = s.set(Clock=1)
                    s.set(A=9, B=5)
                    fall = s.set(Clock=0)
                    self.assertEqual((6, 0 if split else 10), (rise.read("QA"), rise.read("QB")))
                    self.assertEqual((6, 5 if split else 10), (fall.read("QA"), fall.read("QB")))

        with Project.open(self.path) as p, p.edit() as d:
            a, b = d.main.find("Reg")
            inner_a, inner_b = a.inside.pin("Q"), b.inside.pin("Q")
            a_q = a["Q"]
            b = b.specialize("Falling")
            b.definition.one("Register").update(trigger="falling")
            self.reject(d, "STALE_REVISION", lambda: inner_b.ports)
            self.assertTrue(d.main.same_net(a_q, d.main.pin("QA")[0]))
            with d.simulate(observe={"a": inner_a, "b": b.inside.pin("Q")}) as run:
                run.set(A=5, B=15, Clock=0)
                hit = run.set(Clock=1)
                self.assertEqual((5, 0), (hit.read("a"), hit.read("b")))
            check(d, True)
            p.apply(d)
            p.undo()
            check(p, False)
            self.assertEqual(original, self.path.read_bytes())
            p.redo()
            check(p, True)
            p.save()
        with Project.open(self.path) as received:
            check(received, True)
