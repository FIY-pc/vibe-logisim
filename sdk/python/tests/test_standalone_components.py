"""Build without a reader, then reopen the very same file with Logisim."""
from contextlib import contextmanager, nullcontext
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from compatibility_readers import readers
from vibelogisim import Project, SDKError
from vibelogisim._transport import executable


class StandaloneComponents(unittest.TestCase):
    def setUp(self):
        home = TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.path = self.root / "memory.circ"

    @contextmanager
    def offline(self):
        # A wheel has no desktop product manifest or sibling runtime.
        with patch.dict(os.environ, VIBE_SDK_BIN=str(executable()), VIBE_SDK_APP="",
                        VIBE_WORKBENCH_RESOURCES=str(self.root), PATH=str(self.root),
                        JAVA_HOME=str(self.root), VIBE_SDK_CACHE=str(self.root / "cache")):
            for key in ("VIBE_LOGISIM_JAR", "VIBE_LOGISIM_LEGACY_JAR"):
                os.environ.pop(key, None)
            yield

    def blank(self, version):
        self.path.write_text(f"""<project source="{version}" version="1.0">
            <lib name="w" desc="#Wiring"/><lib name="a" desc="#Arithmetic"/>
            <lib name="m" desc="#Memory"/><lib name="io" desc="#I/O"/>
            <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
        return self.path

    @staticmethod
    def layout(circuit):
        return {part.kind: (
            part.bounds,
            [(p.index, p.location, p.width, p.direction, p.role, p.tooltip) for p in part.ports],
            {k: v["value"] for k, v in part.properties().items()},
        ) for part in circuit.components}

    def test_port_order_and_effective_properties_match_the_file_reader(self):
        for version in readers("2.7.1", "2.15.0.2", "2.16.2.2"):
            with self.subTest(version=version):
                with self.offline(), Project.open(self.blank(version)) as p, p.edit() as d:
                    c = d.main
                    r = c.place("Register", (240, 80), library="#Memory", width="4")
                    r.update(width="13", trigger="falling")
                    self.assertEqual(r["clear"].location, (230, 100))
                    self.assertEqual(r["d"].width, 13)
                    ram = c.place("RAM", (480, 80), library="#Memory", bus="separate",
                                  addrWidth="4", dataWidth="16")
                    self.assertEqual(ram["load"].location, (430, 120))
                    self.assertEqual(ram["dataIn"].width, 16)
                    rom = c.place("ROM", (720, 80), library="#Memory", addrWidth="3", dataWidth="8")
                    rom.load([1, 2, 3, 3, 3, 3, 7, 255])
                    ctr = c.place("Counter", (880, 80), library="#Memory", width="8", max="15")
                    self.assertEqual(len(ctr.ports), 8 if version == "2.7.1" else 9)
                    for i, name in enumerate(("D", "T", "J-K", "S-R")):
                        c.place(name + " Flip-Flop", (200 + 180*i, 240), library="#Memory")
                    c.place("Button", (880, 240), library="#I/O", facing="north", color="#00aaff")
                    for i, name in enumerate(("Adder", "Subtractor", "Multiplier", "Divider",
                                              "Comparator", "Negator", "Shifter", "BitAdder", "BitFinder")):
                        opts = {"BitAdder": dict(inputs="6"), "BitFinder": dict(type="high0"),
                                "Comparator": dict(mode="unsigned"), "Shifter": dict(shift="ar")}
                        c.place(name, (120+100*i, 500), library="#Arithmetic", width="13", **opts.get(name, {}))
                    c.place("Clock", (1060, 240), library="#Wiring", labelcolor="#aa1111",
                            labelfont="Dialog bold 14")
                    layout = self.layout(c)
                    self.assertEqual(len(layout), 19)
                    p.apply(d)
                    p.save()
                with self.offline(), Project.open(self.path) as p:
                    self.assertEqual(layout, self.layout(p.main))
                with Project.open(self.path) as p:
                    original = self.layout(p.main)
                    for name, expected in original.items():
                        self.assertEqual(layout[name], expected, name)

    def test_explicit_and_implicit_library_additions_to_a_minimal_file(self):
        example = Path(__file__).resolve().parents[1] / "examples/inverter.circ"
        with self.offline(), Project.open(example) as p, p.edit() as d:
            self.assertEqual(d.add_library("#Arithmetic"), "#Arithmetic")
            self.assertEqual(d.add_library("#I/O"), "#I/O")
            d.main.place("Adder", (500, 200), library="#Arithmetic", width="4")
            d.main.place("Button", (500, 300), library="#I/O")
            d.main.place("Register", (500, 400), library="#Memory")
            self.assertIn("#Memory", d.libraries.values())
            self.assertEqual(d.main.one("Adder")[2].width, 4)

    def test_register_move_wiring_save_reopen_and_independent_edges(self):
        with self.offline(), Project.new() as p, p.edit() as d:
            c = d.main
            r = c.place("Register", (260, 100), library="#Memory", width="4")
            c.connect(c.input("D", (40, 100), width=4), r["d"])
            c.connect(c.input("Clk", (40, 200)), r["clock"])
            c.connect(r["q"], c.output("Q", (480, 100), width=4))
            moved = r.move((80, 0))
            self.assertTrue(c.same_net(moved["d"], c.pin("D")[0]))
            moved.update(trigger="falling")
            p.apply(d)
            p.save(self.path)
        for engine in ("auto", "compatibility"):
            with self.offline() if engine == "auto" else nullcontext(), \
                    Project.open(self.path) as p, p.simulate(engine=engine) as sim:
                self.assertEqual(sim.engine, "rust" if engine == "auto" else "compatibility")
                sim.set(D=11, Clk=0)
                self.assertEqual(sim.set(Clk=1).read("Q"), 0)
                self.assertEqual(sim.set(Clk=0).read("Q"), 11)

    def test_move_next_to_a_screen_and_a_key_button_preserves_contacts(self):
        with self.offline(), Project.new() as p, p.edit() as d:
            c = d.main
            c.peripherals.button((640, 200))
            c.peripherals.pixel_screen((640, 400), width=32, height=32)
            r = c.place("Register", (320, 200), library="#Memory", width="4")
            pin = c.input("D", (120, 200), width=4)
            out = c.output("Q", (520, 200), width=4)
            c.connect(pin, r["d"])
            c.connect(r["q"], out)
            moved = r.move((40, 0))
            self.assertTrue(c.same_net(moved["d"], pin))
            self.assertTrue(c.same_net(moved["q"], out))
            self.assertFalse(c.width_errors)

    def test_edit_requires_the_original_layout_as_well_as_the_new_one(self):
        path = self.blank("2.16.2.2")
        path.write_text(path.read_text(encoding="utf-8").replace(
            '<circuit name="main"/>', '<circuit name="main">'
            '<comp lib="m" name="RAM" loc="(300,100)"><a name="bus" val="combined"/></comp>'
            '</circuit>'), encoding="utf-8")
        with self.offline(), Project.open(path) as p, p.edit() as d:
            before = d.source()
            with self.assertRaisesRegex(SDKError, "VIBE_LOGISIM_JAR"):
                d.main.one("RAM").update(bus="separate")
            self.assertEqual(d.source(), before)

    def test_unsupported_modes_and_typos_never_change_the_draft(self):
        with self.offline(), Project.open(self.blank("2.7.1")) as p, p.edit() as d:
            c = d.main
            ram = c.place("RAM", (400, 120), library="#Memory", bus="separate")
            before = d.source()
            for name, attrs in (
                ("RAM", {}), ("RAM", {"bus": "combined"}), ("RAM", {"bus": "asynch"}),
                ("Register", {"widht": "4"}), ("Register", {"width": "0x10"}), ("Register", {"trigger": "high"}),
                ("Register", {"label": "x\x01y"}), ("Register", {"label": "\ufffe"}),
                ("Counter", {"width": "4", "max": "0xff"}),
                ("Register", {"labelfont": "Dialog plain 012"}),
                ("Register", {"labelcolor": "#FFAABB"}),
                ("Counter", {"behavior": "new"}), ("D Flip-Flop", {"NewFFLayout": "true"}),
                ("ROM", {"contents": "addr/data: 8 8 1\n2 3\n"}),
                ("ROM", {"addrWidth": "20"}), ("ROM", {"Select": "low"}),
                ("ROM", {"contents": "addr/data: 8 8\n100\n"}),
            ):
                with self.subTest(name=name, attrs=attrs), self.assertRaisesRegex(SDKError, "VIBE_LOGISIM_JAR"):
                    c.place(name, (620, 120), library="#Memory", **attrs)
                self.assertEqual(before, d.source())
            with self.assertRaisesRegex(SDKError, "VIBE_LOGISIM_JAR"):
                ram.update(bus="combined")
            self.assertEqual(before, d.source())
