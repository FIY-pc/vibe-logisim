"""ROM images remain ordinary attributes and travel with the circuit."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from compatibility_readers import readers
from vibelogisim import Project, SDKError


class RomTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "table.circ"

    def test_memory_contacts_in_both_native_formats(self):
        separate = ["dataOut", "address", "chipSelect", "load", "clear", "clock", "store", "dataIn"]
        shared = ["data", *separate[1:6]]
        for version in readers("2.15.0.2", "2.16.2.2", "2.7.1"):
            self.path.write_text(f"""<project source="{version}" version="1.0">
                <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
                <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
            with self.subTest(version=version), Project.open(self.path) as p, p.edit() as d:
                c = d.main
                for y, bus, roles in ((200, "separate", separate), (400, "combined", shared),
                                      (600, "asynch", shared[:-1]), (800, None, separate[:3])):
                    attrs = {"bus": bus} if bus else {}
                    chip = c.place("RAM" if bus else "ROM", (400, y), library="#Memory",
                                   addrWidth="6", dataWidth="16", Select="high", **attrs)
                    self.assertEqual([q.role for q in chip.ports], roles)
                    self.assertEqual(chip.address.width, 6)
                    self.assertEqual(chip[roles[0]].width, 16)
                    self.assertEqual(chip[0].direction, "inout" if roles[0] == "data" else "output")
                    if bus == "separate":
                        clock = c.input("CLK", (60, 300))
                        c.connect(clock, chip["clock"])
                        self.assertEqual(c.adjacent(clock, kind="RAM", end="clock").one().id, chip.id)
                        self.assertFalse(c.adjacent(clock, kind="RAM", end="load"))
                    # The full geometry view must retain the same identity.
                    self.assertTrue(chip.bounds)
                    self.assertEqual([q.role for q in chip.ports], roles)
                p.apply(d)
                self.assertEqual([q.role for q in p.main.one("ROM").ports], separate[:3])

    def check(self, doc, values):
        chip = doc.main.one("ROM")
        self.assertEqual(chip.words, tuple(values))
        for engine in ("rust", "compatibility"):
            with doc.simulate(engine=engine, observe={"Q": chip[0]}) as s:
                self.assertEqual([s.set(A=i).read("Q") for i in range(len(values))], values)

    def test_replace_patch_then_undo(self):
        self.path.write_text("""<project source="2.16.2.2" version="1.0">
            <lib desc="#Wiring" name="0"/><lib desc="#Memory" name="4"/>
            <main name="main"/><circuit name="main"/></project>""", encoding="utf-8")
        with Project.open(self.path) as p, p.edit() as d:
            address = d.main.input("A", (80, 100), width=3)
            rom = d.main.place("ROM", (330, 100), library="#Memory",
                               addrWidth="3", dataWidth="8", Select="high")
            rom.load([91] * 8)
            d.main.connect(address, rom[1])
            self.check(d, [91] * 8)
            p.apply(d)
            with p.edit() as draft:
                rom = draft.main.one("ROM")
                rom.load(v for v in (0, 255, 3))
                rev = draft.revision
                rom.load([0, 255, 3])
                self.assertEqual(draft.revision, rev)
                rom.load([128], at=7)
                rom.load([12], at=0)
                self.check(draft, [12, 255, 3, 0, 0, 0, 0, 128])
                self.assertEqual(p.main.one("ROM").words, (91,) * 8)
                p.apply(draft)
            p.undo()
            self.check(p, [91] * 8)
            p.redo()
            p.save()
        with Project.open(self.path) as received:
            self.check(received, [12, 255, 3, 0, 0, 0, 0, 128])
            with self.assertRaises(SDKError):
                received.main.one("ROM").load([3])

    def test_unsigned_and_capacity_fail_without_editing(self):
        with Project.new() as p, p.edit() as d:
            rom = d.main.place("ROM", (200, 200), library="#Memory",
                               addrWidth="2", dataWidth="1", Select="high")
            rom.load([1, 0])
            before = d.revision
            for data, at in (([2], None), ([1, 0], 3), ([0], 4), ([0] * 5, None)):
                reason = "address 0 exceeds the 1-bit" if data == [2] else "exceeds the ROM capacity of 4 words"
                with self.subTest(data=data, at=at), self.assertRaisesRegex(SDKError, reason) as caught:
                    rom.load(data, at=at)
                self.assertEqual(caught.exception.code, "ROM")
            for data in ([-1], [True], [2**32], [0.5], b"1", "abcd", {1, 3}):
                with self.assertRaises((TypeError, ValueError)):
                    rom.load(data)
            self.assertEqual(rom.words, (1, 0, 0, 0))
            self.assertEqual(d.revision, before)
            rom.load([])
            self.assertEqual(rom.words, (0, 0, 0, 0))

    def test_same_name_is_not_a_rom(self):
        with Project.new() as p, p.edit() as d:
            part = d.main.input("ROM", (70, 100)).component
            with self.assertRaises(SDKError):
                part.load([1])
            with self.assertRaises(SDKError):
                _ = part.words
