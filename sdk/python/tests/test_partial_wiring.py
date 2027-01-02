"""An unrelated fault must not require rebuilding the sheet before editing it."""
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from compatibility_readers import readers
from vibelogisim import Project, SDKError


def pin(x, y, name, width=1, *, output=False):
    face = "west" if output else "east"
    return f'''<comp name="Pin" lib="0" loc="({x},{y})">
        <a name="label" val="{name}"/><a name="width" val="{width}"/>
        <a name="tristate" val="false"/><a name="facing" val="{face}"/>
        <a name="output" val="{str(output).lower()}"/></comp>'''


SPLITTER = '''<comp name="Splitter" lib="0" loc="(300,160)">
    <a name="appear" val="center"/><a name="facing" val="west"/>
    <a name="fanout" val="2"/><a name="incoming" val="4"/>
    <a name="bit0" val="0"/><a name="bit1" val="1"/>
    <a name="bit2" val="0"/><a name="bit3" val="1"/></comp>'''


class PartialWiringTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "unfinished.circ"

    def write(self, body, version):
        self.path.write_text(f'''<project source="{version}" version="1.0">
            <lib desc="#Wiring" name="0"/><main name="main"/>
            <circuit name="main">{body}</circuit></project>''', encoding="utf-8")

    def rejected(self, draft, op, code="REWIRE"):
        revision = draft.revision
        with self.assertRaises(SDKError) as caught:
            op()
        self.assertEqual(caught.exception.code, code)
        self.assertEqual(draft.revision, revision)
        return str(caught.exception)

    def test_other_width_errors_loose_copper_and_a_plain_crossing_survive(self):
        crossing = '<wire from="(160,30)" to="(160,110)"/>'
        untouched = f'''<!-- Keep these notes and stubs. -->
            {pin(80, 400, "Broken", 4)}{pin(300, 400, "Mismatch", output=True)}
            <wire from="(80,400)" to="(300,400)"/>
            {pin(500, 400, "Direct")}{pin(500, 400, "Wide", 2, output=True)}
            <comp lib="0" name="Probe" loc="(500,300)"/>
            <wire from="(440,220)" to="(510,220)"/>'''
        for version in readers("2.15.0.2", "2.16.2.2"):
            with self.subTest(version=version):
                self.write(f'''
                    {pin(80, 60, "A")}{pin(300, 60, "Tap", output=True)}
                    <wire from="(80,60)" to="(300,60)"/>{crossing}
                    {pin(300, 140, "Y", output=True)}{pin(80, 240, "B")}
                    {untouched}''', version)
                original = self.path.read_bytes()
                with Project.open(self.path) as p, p.edit() as d:
                    c = d.main
                    a, b, y = (c.pin(name)[0] for name in ("A", "B", "Y"))
                    self.assertEqual(len(c.width_errors), 2)
                    c.connect(a, y)
                    wired = d.revision
                    c.connect(a, y, via=((40, 60), (40, 140)))
                    c.replace_input(y, a)
                    self.assertEqual(wired, d.revision)
                    self.assertEqual({part.label for part in c.adjacent(a)}, {"Tap", "Y"})
                    self.rejected(d, lambda: c.connect(b, y))
                    for name in ("Direct", "Mismatch"):
                        bad = c.pin(name)[0]
                        self.rejected(d, lambda: bad.net_ids, "UNRESOLVED")
                        self.assertIn(bad.component.id,
                                      self.rejected(d, lambda: c.replace_input(y, bad)))
                    # The cut is a private preview even when routing then fails.
                    self.rejected(d, lambda: c.replace_input(y, b, via=((135, 155),)))
                    self.assertEqual(wired, d.revision)
                    self.assertTrue(c.same_net(a, y))
                    c.replace_input(y, b)
                    p.apply(d)
                    self.assertEqual(len(p.main.width_errors), 2)
                    p.undo()
                    self.assertFalse(p.main.same_net(p.main.pin("A")[0], p.main.pin("Y")[0]))
                    self.assertFalse(p.main.same_net(p.main.pin("B")[0], p.main.pin("Y")[0]))
                    p.redo()
                    self.assertEqual(original, self.path.read_bytes())
                    p.save()
                saved = self.path.read_text(encoding="utf-8")
                self.assertIn(untouched, saved)
                self.assertIn(crossing, saved)
                with Project.open(self.path) as p, p.simulate(engine="compatibility") as run:
                    self.assertEqual(len(p.main.width_errors), 2)
                    for a, b in product(range(2), repeat=2):
                        result = run.set(A=a, B=b)
                        self.assertEqual((a, b), (result.read("Tap"), result.read("Y")))

    def test_replace_and_add_on_an_unfinished_sheet_are_one_checked_change(self):
        # The first document wire spans a T. Only the part right of the T
        # belongs to Y. Its left half will also receive a new branch.
        side = f'''{pin(80, 400, "Wide", 4)}{pin(360, 400, "Bad", output=True)}
            <wire from="(80,400)" to="(360,400)"/>'''
        self.write(f'''
            {pin(80, 100, "A")}{pin(360, 100, "Y", output=True)}
            {pin(80, 220, "B")}{pin(360, 220, "CopyB", output=True)}
            {pin(360, 40, "Tap", output=True)}{pin(360, 300, "Q", output=True)}
            {pin(80, 300, "Bus", 2)}
            <wire from="(80,100)" to="(360,100)"/>
            <wire from="(160,100)" to="(160,40)"/>
            <wire from="(160,40)" to="(360,40)"/>
            <wire from="(80,220)" to="(360,220)"/>
            {side}''', "2.16.2.2")
        original = self.path.read_bytes()
        with Project.open(self.path) as p, p.edit() as d:
            c = d.main
            a, b, y, q, bad = (c.pin(name)[0] for name in ("A", "B", "Y", "Q", "Bad"))
            self.assertEqual(len(c.width_errors), 1)
            old = d.source()

            def trial(other):
                with c.route() as r:
                    r.replace_input(y, b, tap_x=220)
                    other(r)

            for other in (
                lambda r: r.connect(a, y),                     # satisfied before the change
                lambda r: r.replace_input(bad, b),             # existing width fault on target
                lambda r: r.connect(c.pin("Wide")[0], q),     # faulty source
                lambda r: r.connect(c.pin("Bus")[0], q),      # new width fault
                lambda r: r.connect(a, q, tap=(230, 100)),    # tap would be removed
                lambda r: r.connect(a, q, via=[(160, 170)]),  # invalid after the cut
            ):
                self.rejected(d, lambda: trial(other))
                self.assertEqual(d.source(), old)
                self.assertTrue(c.same_net(y, a))
                self.assertFalse(c.same_net(q, a))

            trial(lambda r: r.connect(a, q, tap_x=120))
            self.assertTrue(c.same_net(y, b))
            self.assertTrue(c.same_net(q, a))
            self.assertTrue(c.same_net(c.pin("Tap")[0], a))
            self.assertTrue(c.same_net(c.pin("CopyB")[0], b))
            self.assertIn(((220, 100), (220, 220)),
                          {tuple(sorted((w.start, w.end))) for w in c.wires})
            self.assertIn(side, d.source())
            self.assertEqual(len(c.width_errors), 1)
            wired = d.revision
            trial(lambda r: r.connect(a, q, tap_x=120))
            self.assertEqual(d.revision, wired)
            p.apply(d)
            p.undo()
            self.assertEqual(p.source(), old)
            p.redo()
            self.assertEqual(self.path.read_bytes(), original)
            p.save()
        with Project.open(self.path) as p, p.simulate(engine="compatibility") as run:
            self.assertIn(side, p.source())
            self.assertEqual(len(p.main.width_errors), 1)
            for a, b in product(range(2), repeat=2):
                result = run.set(A=a, B=b)
                self.assertEqual((a, a, b, b), tuple(
                    result.read(name) for name in ("Tap", "Q", "CopyB", "Y")))

    def test_passive_contacts_preserve_interleaved_bits(self):
        self.write(f'''
            {SPLITTER}
            {pin(100, 150, "A", 2)}{pin(100, 260, "B", 2)}
            {pin(420, 160, "W", 4, output=True)}
            <comp name="Tunnel" lib="0" loc="(160,260)">
                <a name="width" val="2"/><a name="label" val="Odd"/></comp>
            <wire from="(100,260)" to="(160,260)"/>
            <comp name="Tunnel" lib="0" loc="(120,160)">
                <a name="width" val="2"/><a name="label" val="Odd"/>
                <a name="facing" val="east"/></comp>''', "2.16.2.2")
        with Project.open(self.path) as p, p.edit() as d:
            c = d.main
            s = c.one("Splitter")
            w = c.pin("W")[0]
            self.rejected(d, lambda: c.connect(s["trunk"], w))
            c.connect(c.pin("A")[0], s.branch(0))
            self.rejected(d, lambda: c.connect(s["trunk"], w))
            c.connect(c.one("Tunnel", at=(120, 160))[0], s.branch(1))
            c.connect(s["trunk"], w)
            self.assertEqual(w.net_ids[::2], c.pin("A")[0].net_ids)
            self.assertEqual(w.net_ids[1::2], c.pin("B")[0].net_ids)
            p.apply(d)
            p.save()
        with Project.open(self.path) as p, p.simulate(engine="compatibility") as run:
            for a, b in product(range(4), repeat=2):
                expected = (a & 1) | ((b & 1) << 1) | ((a & 2) << 1) | ((b & 2) << 2)
                self.assertEqual(run.set(A=a, B=b).read("W"), expected)

    def test_bad_branch_has_no_authority_over_other_resolved_bits(self):
        self.write(f'''
            {SPLITTER}
            {pin(90, 150, "Even", 2)}{pin(90, 160, "Broken")}
            <wire from="(90,160)" to="(280,160)"/>
            {pin(420, 160, "W", 4, output=True)}
            {pin(100, 80, "Replacement", 2)}
            {pin(420, 80, "Copy", 4, output=True)}
            <wire from="(300,160)" to="(420,160)"/>''', "2.16.2.2")
        with Project.open(self.path) as p, p.edit() as d:
            c = d.main
            s = c.one("Splitter")
            c.connect(c.pin("Even")[0], s.branch(0))
            c.replace_input(s.branch(0), c.pin("Replacement")[0])
            self.rejected(d, lambda: c.connect(s["trunk"], c.pin("Copy")[0]))
            self.rejected(d, lambda: c.replace_input(s.branch(1), c.pin("Even")[0]))
            trunk = c.pin("W")[0]
            self.rejected(d, lambda: trunk.net_ids, "UNRESOLVED")
            for bit in (1, 3):
                self.rejected(d, lambda: trunk[bit].net_id, "UNRESOLVED")
            self.assertEqual((trunk[0].net_id, trunk[2].net_id), c.pin("Replacement")[0].net_ids)
            self.assertTrue(any(b.port.component.id == s.id and b.index == 2
                                for b in trunk[2].contacts))
            cut = c.fragment(s)
            self.assertEqual([cut.net(s["trunk"][i]).direction for i in range(4)],
                             ["passive", "unresolved", "passive", "unresolved"])
            self.rejected(d, lambda: cut.simulate(drives={"W": s["trunk"]}, observe={}),
                          "UNRESOLVED")
            with cut.simulate(drives={"X": s.branch(0)}, observe={"W": s["trunk"]}) as run:
                self.assertEqual(run.set(X=2).bits("W"), "x1x0")
            self.assertEqual(len(c.width_errors), 1)

    def test_same_value_from_two_drivers_cannot_certify_a_repeat(self):
        self.write(f'''
            {pin(80, 80, "A")}{pin(80, 180, "B")}
            {pin(330, 80, "Y", output=True)}{pin(330, 180, "Free", output=True)}
            <wire from="(80,80)" to="(330,80)"/>
            <wire from="(80,180)" to="(190,180)"/>
            <wire from="(190,180)" to="(190,80)"/>''', "2.16.2.2")
        with Project.open(self.path) as p, p.edit() as d:
            with p.simulate(engine="compatibility") as run:
                self.assertEqual(run.set(A=1, B=1).bits("Y"), "1")
                self.assertEqual(run.set(A=1, B=0).bits("Y"), "e")
            c = d.main
            a, y = c.pin("A")[0], c.pin("Y")[0]
            self.assertTrue(c.same_net(a, y))
            self.assertIn("multiple drivers", self.rejected(d, lambda: c.connect(a, y)))
            self.assertIn("multiple drivers", self.rejected(d, lambda: c.replace_input(y, a)))
            self.assertIn("multiple drivers", self.rejected(d, lambda: c.connect(a, c.pin("Free")[0])))

    def test_repeated_edit_produces_no_history_entry(self):
        with Project.new() as p:
            with p.edit() as draft:
                c = draft.main
                a = c.input("A", (60, 90))
                y = c.output("Y", (210, 90))
                c.connect(a, y)
                p.apply(draft)
            wired = p.revision
            with p.edit() as draft:
                c = draft.main
                c.connect(c.pin("A")[0], c.pin("Y")[0])
                p.apply(draft)
            self.assertEqual(p.revision, wired)
            p.undo()
            self.assertFalse(p.main.components)

    def test_permuted_bus_is_not_an_existing_connection(self):
        # Two splitters exchange the even and odd bit groups.
        right = SPLITTER.replace("300,160", "440,160")
        for index in range(4):
            right = right.replace(f'bit{index}" val="{index % 2}"',
                                  f'bit{index}" val="{1 - index % 2}"')
        left = SPLITTER.replace("west", "east")
        self.write(f'''
            {pin(80, 160, "A", 4)}{pin(640, 160, "Y", 4, output=True)}
            {left}{right}
            <wire from="(80,160)" to="(300,160)"/>
            <wire from="(320,150)" to="(420,150)"/>
            <wire from="(320,160)" to="(420,160)"/>
            <wire from="(440,160)" to="(640,160)"/>''', "2.16.2.2")
        with Project.open(self.path) as p, p.edit() as draft:
            c = draft.main
            a, y = c.pin("A")[0], c.pin("Y")[0]
            self.assertEqual(set(a.net_ids), set(y.net_ids))
            self.assertFalse(c.same_net(a, y))
            self.rejected(draft, lambda: c.connect(a, y))
            c.replace_input(y, a)
            self.assertTrue(c.same_net(a, y))
