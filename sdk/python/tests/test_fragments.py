"""Compare independent drives with the connections actually present on the sheet."""
from itertools import product
import unittest

from vibelogisim import Project, SDKError


def inverter(c, at):
    return c.place("NOT Gate", at, library="#Gates", size="20")


class FragmentTests(unittest.TestCase):
    def rejected(self, code, fn):
        with self.assertRaises(SDKError) as caught:
            fn()
        self.assertEqual(caught.exception.code, code)

    def test_two_inputs_on_one_external_signal(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            d = c.input("D", (60, 120))
            a = inverter(c, (190, 80))
            b = inverter(c, (190, 160))
            c.connect((60, 120), (100, 120))
            c.connect((100, 120), (100, 80), (170, 80))
            c.connect((100, 120), (100, 160), (170, 160))
            revision = draft.revision
            first, second = a.inputs[0], b.inputs[0]
            probes = {"Y": a.out, "Z": b.out}
            part = c.fragment(a, b)
            self.assertEqual(len(part.inputs), 2)
            self.assertEqual(len(part.outputs), 2)
            self.assertIsNot(part.net(first[0]), part.net(second[0]))
            for i in part.inputs:
                self.assertEqual(i.original, d[0].net_id)
                self.assertEqual([v.port.component.label for v in i.outside_drivers], ["D"])
            joined = c.fragment(a, b, wires=c.wires[1:])
            self.assertEqual(len(joined.inputs), 1)
            self.assertIs(joined.net(first[0]), joined.net(second[0]))
            self.assertEqual(joined.inputs[0].landings, ((100, 120),))
            self.rejected("DRIVER", lambda: joined.simulate(
                drives={"A": first, "B": second}, observe=probes))
            self.rejected("REFERENCE", lambda: joined.simulate(drives={"D": d}, observe=probes))
            with c.simulate(observe=probes) as whole:
                sample = whole.set(D=1)
                for engine in ("auto", "compatibility"):
                    with part.simulate(drives={"A": first, "B": second},
                                       observe=probes, engine=engine) as trial:
                        for x, y in product(range(2), repeat=2):
                            result = trial.set(A=x, B=y)
                            self.assertEqual((result.read("Y"), result.read("Z")), (1-x, 1-y))
                        self.rejected("REFERENCE", lambda: result.port(draft, "Y"))
                self.assertEqual(whole.sample.signals, sample.signals)
                self.assertEqual((sample.read("Y"), sample.read("Z")), (0, 0))
                self.assertEqual(whole.set(D=0).read("Y"), 1)
            self.assertEqual(draft.revision, revision)
            project.apply(draft)
            self.rejected("CLOSED", lambda: part.simulate(drives={}, observe=probes))
            self.assertTrue(project.main.same_net(project.main.pin("D")[0],
                                                 project.main.one("NOT Gate", at=(190, 80)).inputs[0]))

    def test_private_wires_t_junction_and_crossing(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            a = inverter(c, (160, 120))
            b = inverter(c, (280, 120))
            c.connect((160, 120), (260, 120))
            c.input("U", (180, 40))
            c.output("V", (180, 180))
            c.connect((180, 40), (180, 180))
            c.connect((400, 80), (400, 180))
            part = c.fragment(a, b)
            self.assertEqual([w.id for w in part.wires], [c.wires[0].id])
            self.assertEqual(part.net(a.out[0]).direction, "internal")
            self.assertEqual(len(part.inputs), 1)
            self.assertEqual(len(part.outputs), 1)
            self.rejected("DRIVER", lambda: part.simulate(drives={"K": b.inputs[0]}, observe={}))
            with part.simulate(drives={"I": a.inputs[0]}, observe={"O": b.out}) as run:
                self.assertEqual([run.set(I=i).read("O") for i in (0, 1)], [0, 1])
            c.output("Tap", (230, 200))
            c.connect((230, 120), (230, 200))
            self.rejected("STALE_REVISION", lambda: part.net(a.out[0]))
            part = c.fragment(a, b, wires=[w for w in c.wires if (230, 200) not in (w.start, w.end)])
            self.assertEqual([(w.start, w.end) for w in part.through], [((180, 40), (180, 180))])
            self.assertEqual(part.net(a.out[0]).landings, ((230, 120),))
            self.assertEqual([p.port.component.label for p in part.net(a.out[0]).outside], ["Tap"])

    def test_same_label_tunnel_can_cross_the_boundary(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            d = c.input("D", (80, 80))
            t = c.place("Tunnel", (130, 80), library="#Wiring", label="wire")
            u = c.place("Tunnel", (180, 160), library="#Wiring", label="wire", facing="east")
            gate = inverter(c, (300, 160))
            c.connect(d.location, t[0].location)
            c.connect(u[0].location, gate.inputs[0].location)
            part = c.fragment(u, gate, wires=c.wires[1:])
            self.assertEqual(part.inputs[0].landings, ((180, 160),))
            self.assertEqual([p.port.component.label for p in part.inputs[0].outside_drivers], ["D"])
            self.assertEqual(part.net(u[0][0]), part.net(gate.inputs[0][0]))
            both = c.fragment(d.component, t, u, gate)
            self.assertFalse(both.inputs)
            with both.simulate(drives={"X": d}, observe={"Y": gate.out}) as run:
                self.assertEqual(run.set(X=1).read("Y"), 0)

    def test_shared_driver_does_not_become_an_input(self):
        with Project.new() as project, project.edit() as draft:
            c = draft.main
            a = c.place("Controlled Buffer", (200, 120), library="#Gates", width="2")
            b = c.place("Controlled Buffer", (400, 120), library="#Gates", width="2", facing="west")
            c.connect((200, 120), (400, 120))
            part = c.fragment(a)
            for i in range(2):
                n = part.net(a.out[i])
                self.assertEqual(n.direction, "shared")
                self.assertEqual([p.port.component.id for p in n.drivers], [a.id])
                self.assertEqual([p.port.component.id for p in n.outside_drivers], [b.id])
            self.rejected("DRIVER", lambda: part.simulate(drives={"K": a.out}, observe={}))
            with part.simulate(drives={"A": a.inputs[0], "en": a.inputs[1]},
                               observe={"out": a.out}) as run:
                self.assertEqual(run.set(A=2, en=1).read("out"), 2)
                self.assertEqual(run.set(en=0).bits("out"), "xx")
