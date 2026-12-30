"""Promote a trial to a reusable local definition, checking the saved result."""
from itertools import product
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from compatibility_readers import readers
from vibelogisim import Project, SDKError


def inverter(c, x, y, width=1):
    return c.place("NOT Gate", (x, y), library="#Gates", size="30", width=str(width))


def geometry(c):
    return ([(p.id, p.kind, p.location, dict(p.attributes)) for p in c.components],
            [(w.start, w.end) for w in c.wires])


def halves(x):
    return ((x & 1) | ((x >> 1) & 2), ((x >> 1) & 1) | ((x >> 2) & 2))


class ExtractTests(unittest.TestCase):
    def unchanged(self, d, fn):
        before = d.revision
        with self.assertRaises(SDKError) as failed:
            fn()
        self.assertEqual(d.revision, before)
        return failed.exception.code

    def test_permuted_bus_two_instances_and_reopen(self):
        for version in readers("2.15.0.2", "2.16.2.2"):
            with self.subTest(version=version), TemporaryDirectory() as tmp:
                path = Path(tmp) / "pair.circ"
                path.write_text(f"""<project source="{version}" version="1.0">
                    <lib desc="#Wiring" name="0"/><lib desc="#Gates" name="1"/>
                    <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
                original = path.read_bytes()
                with Project.open(path) as p, p.edit() as d:
                    c = d.main
                    s = c.place("Splitter", (160, 120), library="#Wiring", appear="center",
                                fanout="2", incoming="4", facing="east",
                                bit0="0", bit1="1", bit2="0", bit3="1")
                    c.connect(c.input("Data", (70, 120), width=4).location, s["trunk"].location)
                    for i, label in enumerate(("E", "O")):
                        y = s.branch(i).location[1]
                        c.connect(s.branch(i).location, c.output(label, (320, y), width=2).location)
                    before = geometry(c)
                    part = c.fragment(s)
                    with part.simulate(drives={"Bus": s[0]}, observe={"E": s[1], "O": s[2]}) as r:
                        for x in range(16):
                            sample = r.set(Bus=x)
                            self.assertEqual((sample.read("E"), sample.read("O")), halves(x))
                    cell = part.extract("Halves", inputs={"Bus": (s[0], (70, 120))},
                                        outputs={"E": (s[1], (300, s[1].location[1])),
                                                 "O": (s[2], (300, s[2].location[1]))})
                    self.assertEqual(geometry(c), before)
                    board = d.add_circuit("Pair")
                    for name, y in (("L", 100), ("R", 200)):
                        device = board.place(cell, (200, y))
                        x, row = device["Bus"].location
                        board.connect(board.input(name, (x-80, row), width=4), device["Bus"])
                        for pin in ("E", "O"):
                            x, row = device[pin].location
                            board.connect(device[pin], board.output(name+pin, (x+80, row), width=2))
                    self.assertEqual(len(board.find("Halves")), 2)
                    self.assertEqual(len(d.circuits), 3)
                    p.apply(d)
                    self.assertEqual(original, path.read_bytes())
                    p.save()
                with Project.open(path) as p:
                    self.assertEqual(geometry(p.main), before)
                    with p.main.simulate() as run:
                        for x in range(16):
                            v = run.set(Data=x)
                            self.assertEqual((v.read("E"), v.read("O")), halves(x))
                    with p.circuit("Pair").simulate() as run:
                        for a, b in product(range(16), repeat=2):
                            v = run.set(L=a, R=b)
                            self.assertEqual(tuple(v.read(k) for k in ("LE", "LO", "RE", "RO")),
                                             (*halves(a), *halves(b)))

    def test_fanout_keeps_internal_wires_and_does_not_join_drives(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = inverter(c, 170, 120)
            b = inverter(c, 310, 80)
            e = inverter(c, 310, 160)
            c.connect((170, 120), (220, 120))
            for y in (80, 160):
                c.connect((220, 120), (220, y), (280, y))
            part = c.fragment(a, b, e)
            wires = {(w.start, w.end) for w in part.wires}
            self.assertEqual(len(wires), 5)
            self.assertEqual(len(part.inputs), 1)
            inp = {"D": (a.inputs[0], (80, 120))}
            out = {"Top": (b.out, (390, 80)), "Low": (e.out, (390, 160))}
            self.unchanged(d, lambda: part.extract("Cell", outputs=out))
            self.unchanged(d, lambda: part.extract("Cell", inputs=inp, outputs={
                **out, "Low": (e.out, (350, 160), (350, 80))}))
            self.unchanged(d, lambda: part.extract("Cell", inputs=inp, outputs={
                **out, "Low": (e.out, (390, 100))}))
            self.unchanged(d, lambda: part.extract("main", inputs=inp, outputs=out))
            cell = part.extract("Cell", inputs=inp, outputs=out)
            self.assertLessEqual(wires, {(w.start, w.end) for w in cell.wires})
            with cell.simulate() as run:
                for x in (1, 0):
                    v = run.set(D=x)
                    self.assertEqual((v.read("Top"), v.read("Low")), (x, x))
            self.assertEqual("STALE_REVISION", self.unchanged(d, lambda: part.extract("Copy")))

    def test_in_place_matches_real_parent_terminals_and_undo(self):
        with Project.new() as p:
            with p.edit() as d:
                c = d.main
                gate = inverter(c, 130, 120)
                c.connect(c.input("A", (50, 120)), gate.inputs[0])
                c.connect(gate.out, c.output("Y", (210, 120)))
                c.connect((170, 120), c.output("Tap", (170, 220)).location)
                p.apply(d)
            before = p.revision
            original = geometry(p.main)
            with p.edit() as d:
                c = d.main
                gate = c.one("NOT Gate")
                part = c.fragment(gate)

                def substitute(at):
                    return part.extract("Inverter", inputs={"D": (gate.inputs[0], (50, 120))},
                                        outputs={"Q": (gate.out, (210, 120))}, replace_at=at)

                self.assertEqual(self.unchanged(d, lambda: substitute((140, 120))), "INTERFACE")
                self.assertEqual(len(d.circuits), 1)
                substitute((130, 120))
                self.assertEqual(len(c.find("Inverter")), 1)
                self.assertFalse(c.find("NOT Gate"))
                p.apply(d)
            self.assertEqual(geometry(p.main)[1], original[1])
            p.undo()
            self.assertEqual(p.revision, before)
            self.assertEqual(geometry(p.main), original)
            self.assertEqual(len(p.circuits), 1)
            p.redo()
            with p.main.simulate() as run:
                for x in (0, 1):
                    v = run.set(A=x)
                    self.assertEqual((v.read("Y"), v.read("Tap")), (1-x, 1-x))

    def test_stale_configuration_changed_shape_and_shared_driver(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            gate = inverter(c, 160, 100)
            before = c.fragment(gate)
            gate.update(width="2")
            self.assertEqual(self.unchanged(d, lambda: before.extract("Copy")), "STALE_REVISION")
            a = c.place("Controlled Buffer", (140, 240), library="#Gates")
            b = c.place("Controlled Buffer", (310, 240), library="#Gates", facing="west")
            c.connect(a.out.location, b.out.location)
            shared = c.fragment(a)
            self.assertEqual(self.unchanged(d, lambda: shared.extract("Bad")), "UNRESOLVED")
            wire = d.add_circuit("Wire")
            wire.connect(wire.input("D", (10, 30)), wire.output("Q", (90, 30)))
            inst = c.place(wire, (500, 360))
            part = c.fragment(inst)
            wire.set_symbol(
                {"D": (100, 130), "Q": (230, 130)}, anchor=(100, 130),
                shapes=[dict(tag="rect", x=100, y=100, width=130, height=60)])
            self.assertEqual(self.unchanged(d, lambda: part.extract("Old")), "STALE_REVISION")
            part = c.fragment(inst)
            child = part.extract("Nested", inputs={"I": (inst["D"], (360, 360))},
                                 outputs={"O": (inst["Q"], (700, 360))})
            self.assertEqual(len(child.find("Wire")), 1)
            with child.simulate() as run:
                self.assertEqual(run.set(I=1).read("O"), 1)

    def test_raw_rom_payload_stays_in_both_copies(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "memory.circ"
            raw = """<comp lib="4" loc="(390,150)" name="ROM">
              <a name="Select" val="high"/><!-- keep exactly -->
              <a name="addrWidth" val="3"/><a name="dataWidth" val="8"/>
              <a name="contents">addr/data: 3 8
03 01 04 01 05 09 02 06
</a>
            </comp>"""
            path.write_text(f"""<project source="2.16.2.2" version="1.0">
                <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
                <main name="main"/><circuit name="main">{raw}</circuit></project>""",
                            encoding="utf-8")
            with Project.open(path) as p, p.edit() as d:
                c = d.main
                rom = c.one("ROM")
                part = c.fragment(rom)
                cell = part.extract("Table", inputs={"A": (rom[1], (110, 150)),
                                                     "Enable": (rom[2], (300, 230), (110, 230))},
                                    outputs={"Data": (rom[0], (510, 150))})
                self.assertEqual(rom.words, cell.one("ROM").words)
                p.apply(d)
                p.save()
            self.assertEqual(path.read_text(encoding="utf-8").count(raw), 2)
            with Project.open(path) as p, p.circuit("Table").simulate() as r:
                self.assertEqual([r.set(A=i, Enable=1).read("Data") for i in range(8)],
                                 [3, 1, 4, 1, 5, 9, 2, 6])

    def test_keep_existing_interface_and_reject_wrong_native_size(self):
        with Project.new() as p, p.edit() as d:
            c = d.main
            a = c.input("A", (60, 80))
            y = c.output("Y", (200, 80))
            gate = c.place("NOT Gate", (130, 80), library="#Gates", size="20")
            c.connect(a, gate.inputs[0])
            c.connect(gate.out, y)
            small = c.fragment(gate)
            # The default instance has 30 units between its ports, the gate only 20.
            self.assertEqual(self.unchanged(d, lambda: small.extract(
                "Small", inputs={"A": (gate.inputs[0], (60, 80))},
                outputs={"Y": (gate.out, (200, 80))}, replace_at=gate.location)), "INTERFACE")
            full = c.fragment(a.component, gate, y.component)
            self.unchanged(d, lambda: full.extract("Replace", replace_at=gate.location))
            clone = full.extract("Clone")
            with clone.simulate() as run:
                self.assertEqual(run.set(A=1).read("Y"), 0)
                self.assertEqual(run.set(A=0).read("Y"), 1)
            p.apply(d)
            self.assertEqual(self.unchanged(p, lambda: p.main.fragment(*p.main.components)
                                            .extract("Other")), "READ_ONLY")
