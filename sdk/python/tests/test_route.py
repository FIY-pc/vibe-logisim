"""Route intent follows real terminals. Only the checked wires are stored."""
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from vibelogisim import Project, SDKError

EXAMPLE = Path(__file__).resolve().parents[1] / "examples" / "inverter.circ"


def segments(c):
    return {tuple(sorted((w.start, w.end))) for w in c.wires}


class Routing(TestCase):
    def test_route_errors_identify_the_failed_link_and_preserve_the_draft(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            addr = c.input("地址", (165, 150), width=10, labelloc="west")
            data = c.input("数据", (160, 210), width=8)
            other = c.input("备用", (160, 270), width=10)
            screen = c.peripherals.pixel_screen((260, 150), width=32, height=32, bits=8)
            target = screen.signals["Addr"]
            before = draft.revision
            with self.assertRaises(SDKError) as caught:
                with c.route() as batch:
                    batch.connect(data, screen.signals["Data"])
                    batch.connect(addr, target)
            self.assertEqual(caught.exception.code, "REWIRE")
            self.assertIn("Connection 2", str(caught.exception))
            self.assertIn("(165, 150) is off the 10-unit grid", str(caught.exception))
            self.assertEqual(draft.revision, before)
            self.assertEqual(c.wires, ())
            with self.assertRaises(SDKError) as caught:
                c.connect(data, target)
            self.assertEqual(caught.exception.code, "REWIRE")
            self.assertIn("width 8", str(caught.exception))
            self.assertIn("width 10", str(caught.exception))
            self.assertIn("splitter", str(caught.exception))
            self.assertEqual(draft.revision, before)
            addr.component.move((-5, 0))
            addr = c.pin("地址")[0]
            c.connect(addr, target)
            connected = draft.revision
            with self.assertRaises(SDKError) as caught:
                c.connect(other, target)
            self.assertEqual(caught.exception.code, "REWIRE")
            self.assertIn(f"{screen.id}.0 is already connected", str(caught.exception))
            self.assertIn("replace_input", str(caught.exception))
            self.assertEqual(draft.revision, connected)
            self.assertTrue(c.same_net(addr, target))
            c.replace_input(target, other)
            self.assertFalse(c.same_net(addr, target))
            self.assertTrue(c.same_net(other, target))

    def test_already_wired_off_grid_ports_need_no_new_route(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            source = c.input("A", (165, 150))
            target = c.output("Y", (260, 150))
            c.wire(source.location, target.location)
            before = draft.revision
            c.connect(source, target)
            self.assertEqual(draft.revision, before)
            self.assertTrue(c.same_net(source, target))

    def test_two_leads_share_a_column_and_follow_the_receiver(self):
        for dy in (0, -10):
            with self.subTest(dy=dy), Project.new() as p, p.edit() as d:
                c = d.main
                a = c.input("A", (-240, 60))
                b = c.input("B", (-240, 200))
                for port in (a, b):
                    c.connect(port, c.output("Copy" + port.component.label, (0, port.location[1])))
                old = c.snapshot()
                gate = c.place("AND Gate", (100, 130 + dy), library="#Gates", inputs="2")
                for port, end in zip((a, b), gate.inputs):
                    c.connect(port, end, tap_x=-80)
                    self.assertIn(((-80, end.location[1]), end.location), segments(c))
                    self.assertTrue(c.same_net(port, end))
                old.assert_preserved(c)

    def test_crossbar_from_a_vertical_lead_and_repeated_call(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = c.input("A", (-100, -80))
            c.wire(a.location, (0, -80), (0, 200))
            b = c.output("Q", (260, 150))
            c.connect(a, b, tap_y=0, x=80, y=120)
            self.assertIn(((80, 0), (80, 120)), segments(c))
            self.assertIn(((80, 120), (260, 120)), segments(c))
            rev = d.revision
            c.connect(a, b, tap_y=0, x=80, y=120)
            self.assertEqual(d.revision, rev)

    def test_choose_a_row_column_or_turn(self):
        for opts, line in [
            (dict(first="vertical"), ((0, 0), (0, 200))),
            (dict(first="horizontal"), ((0, 0), (300, 0))),
            (dict(x=120), ((120, 0), (120, 200))),
            (dict(y=130), ((0, 130), (300, 130))),
            (dict(first="horizontal", x=90, y=150), ((90, 0), (90, 150))),
        ]:
            with self.subTest(opts=opts), Project.new() as p, p.edit() as d:
                c = d.main
                a, b = c.input("In", (0, 0)), c.output("Out", (300, 200))
                c.connect(a, b, **opts)
                self.assertIn(line, segments(c))
                self.assertTrue(c.same_net(a, b))

    def test_route_collision_identifies_the_point_without_changing_the_draft(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a, b = c.input("In", (0, 0)), c.output("Out", (300, 200))
            c.output("Other", (120, 100))
            old = d.revision
            with self.assertRaisesRegex(SDKError, "touches another component or wire at .*120, 100"):
                c.connect(a, b, x=120)
            self.assertEqual(d.revision, old)
            c.connect(a, b)
            self.assertTrue(c.same_net(a, b))

    def test_ambiguous_or_invalid_is_not_an_auto_route(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = c.input("A", (0, 0))
            c.wire(a.location, (200, 0), (200, 100), (0, 100))
            b = c.output("B", (300, 180))
            old = d.revision
            for kw, code in [(dict(tap_x=100), "AMBIGUOUS"), (dict(tap_x=240), "NOT_FOUND")]:
                with self.assertRaises(SDKError) as caught:
                    c.connect(a, b, **kw)
                self.assertEqual(code, caught.exception.code)
                self.assertIn(f"branch points at X={kw['tap_x']}", str(caught.exception))
                self.assertIn("specify an exact tap", str(caught.exception))
            with self.assertRaisesRegex(SDKError, "horizontal or vertical"):
                c.connect(a, b, via=[(220, 140)])
            for kw in [dict(tap_x=60, tap_y=0), dict(x=10, y=40), dict(tap_x=True),
                       dict(first="xy"), dict(x=70, via=[(70, 0)]), dict(tap_x=100, tap=(100, 0))]:
                with self.assertRaises(TypeError):
                    c.connect(a, b, **kw)
            self.assertEqual(d.revision, old)
            c.connect(a, b, tap=(100, 100), first="vertical")
            self.assertTrue(c.same_net(a, b))

    def test_group_is_one_change_and_checked_before_commit(self):
        with TemporaryDirectory() as root:
            dest = Path(root) / "two.circ"
            with Project.new() as p, p.edit() as d:
                c = d.main
                a, b = c.input("A", (0, 0)), c.input("B", (0, 100))
                x, y = c.output("X", (300, 50)), c.output("Y", (300, 150))
                old = d.revision
                with self.assertRaises(SDKError):
                    with c.route() as r:
                        r.connect(a, x)
                        r.connect(b, x)
                self.assertEqual(old, d.revision)
                self.assertFalse(c.wires)
                with patch.object(d, "_request", wraps=d._request) as request:
                    with c.route() as r:
                        r.connect(b, y)
                        r.connect(a, x, x=80)
                        self.assertFalse(c.wires)
                    self.assertEqual(request.call_count, 1)
                self.assertIn(((80, 0), (80, 50)), segments(c))
                with self.assertRaises(SDKError):
                    r.connect(b, y)
                p.apply(d)
                p.save(dest)
            with Project.open(dest) as p, p.simulate() as sim:
                for a in (0, 1):
                    row = sim.set(A=a, B=1-a)
                    self.assertEqual((row.read("X"), row.read("Y")), (a, 1-a))

    def test_replace_input_uses_the_same_tap_and_turns_as_connect(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = c.input("A", (0, 0))
            b = c.input("B", (-100, -80))
            c.wire(b.location, (0, -80), (0, -10))
            q = c.output("Q", (300, 200))
            c.connect(a, q)
            c.replace_input(q, b, tap_y=-40, x=80, y=120)
            self.assertIn(((80, -40), (80, 120)), segments(c))
            self.assertIn(((80, 120), (300, 120)), segments(c))
            self.assertTrue(c.same_net(q, b))
            c.replace_input(q, a, first="horizontal", x=90, y=150)
            self.assertIn(((90, 0), (90, 150)), segments(c))
            self.assertFalse(c.same_net(q, b))
            c.replace_input(q, b, tap=(0, -40), first="horizontal")
            self.assertIn(((0, -40), (300, -40)), segments(c))
            rev = d.revision
            c.replace_input(q, b, tap=(0, -40), first="horizontal")
            self.assertEqual(d.revision, rev)

    def test_group_never_flushes_on_error_or_stale_revision(self):
        with Project.open(EXAMPLE) as p, p.edit() as d:
            c = d.main
            a = c.signal("A")
            b = c.output("Copy", (280, 180))
            old = d.revision
            with self.assertRaises(RuntimeError):
                with c.route() as r:
                    r.connect(a, b)
                    raise RuntimeError("cancel")
            self.assertEqual(d.revision, old)
            with self.assertRaises(SDKError) as error:
                with c.route() as r:
                    r.connect(a, b, tap_x=130)
                    c.output("Other", (280, 260))
            self.assertEqual(error.exception.code, "STALE_REVISION")
            self.assertFalse(c.same_net(a, b))
