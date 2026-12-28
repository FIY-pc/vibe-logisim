"""Check the emitted program without requiring a desktop or SDK installation."""
from collections import deque
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from xml.etree import ElementTree as ET

from workloads import cpu


def _interpret(rom, mode):
    """Start with Space pressed. Decode the saved words using the ISA only."""
    a = b = pc = writes = 0
    columns = deque([0] * 16, maxlen=16)
    for edge in range(1, 3_200_001):
        op, k = divmod(rom[pc], 4096)
        following = (pc + 1) % 16
        if op == 0:  # WAIT
            if edge != 1:
                raise AssertionError("Returned to WAIT after Space was released")
        elif op == 1:  # LOAD
            b = k
        elif op == 2:  # IN
            a = int(mode)
        elif op == 3:  # JNZ
            if a % 256:
                following = k % 16
        elif op == 4:  # OUT
            columns.append(a)
            writes += 1
        elif op == 5:  # ADD
            a = (a + k) % 65536
        elif op == 6:  # JMP
            following = k % 16
        elif op == 7:  # DEC
            b = (b - 1) % 4096
        elif op == 8:  # JBNZ
            if b:
                following = k % 16
        elif op == 9:  # HALT
            return dict(ticks=edge * 2 - 1, pc=pc, a=a, b=b, writes=writes,
                        done=1, columns=list(columns))
        else:
            raise AssertionError(f"Unknown opcode {op} at {pc}")
        pc = following
    raise AssertionError("Program failed to halt")


class CpuTests(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)

    def program(self, scale):
        path = self.root / f"cpu-{scale}.circ"
        cpu.build(path, scale)
        source = ET.parse(path).findtext(".//comp[@name='ROM']/a[@name='contents']")
        header, data = source.splitlines()
        self.assertEqual(header, "addr/data: 4 16")
        return [int(word, 16) for word in data.split()]

    def test_closed_form_matches_saved_program_for_both_inputs(self):
        for scale in (1, 16, 128):
            rom = self.program(scale)
            for alternate in (False, True):
                with self.subTest(scale=scale, alternate=alternate):
                    report = cpu.expected(scale, alternate)
                    self.assertEqual(report, _interpret(rom, alternate))
                    self.assertEqual(report, json.loads(json.dumps(report)))
                    self.assertEqual(report["writes"], scale * (1688 if alternate else 2048))
                    self.assertEqual(report["ticks"], 5 + scale * (10192 if alternate else 12368))

    def test_unchanged_completion_time_can_hide_a_bad_display(self):
        rom = self.program(1)
        rom[5] += 256  # Change the high byte of ADD without affecting the zero test.
        altered = _interpret(rom, False)
        expected = cpu.expected(1)
        self.assertNotEqual(altered.pop("columns"), expected.pop("columns"))
        self.assertEqual(altered, expected)

    def test_desktop_controls_and_distinct_indicators(self):
        path = self.root / "panel.circ"
        cpu.build(path, 1)
        top = ET.parse(path).find("circuit[@name='main']")
        button = json.loads(top.findtext("comp[@name='Button']/a[@name='buttonDefinition']"))
        self.assertEqual(button["key"], "Space")
        self.assertEqual(button["height"] % 20, 0)
        self.assertEqual(button["width"] % 10, 0)
        lights = []
        for name in ("DotMatrix", "LED"):
            attrs = {a.get("name"): a.get("val") for a in top.find(f"comp[@name='{name}']")}
            lights.extend((attrs["color"], attrs["offcolor"]))
            if name == "DotMatrix":
                self.assertEqual((attrs["matrixrows"], attrs["matrixcols"]), ("16", "16"))
                self.assertEqual((attrs["inputtype"], attrs["persist"]), ("column", "0"))
            else:
                self.assertEqual(attrs["label"], "DONE")
        self.assertEqual(len(set(lights)), 4)

    def test_scale_is_bounded_by_the_loop_register(self):
        path = self.root / "bad.circ"
        for scale in (False, True, 0, -1, 1.25, 512):
            with self.subTest(scale=scale):
                with self.assertRaises(ValueError):
                    cpu.expected(scale)
                with self.assertRaises(ValueError):
                    cpu.build(path, scale)
                self.assertFalse(path.exists())
        self.assertEqual(self.program(511)[1] & 0xFFF, 4088)
        self.assertLess(cpu.expected(511)["writes"], 1 << 20)

    def test_rebuild_is_deterministic_and_preserves_existing_drawings(self):
        first, second = self.root / "a.circ", self.root / "b.circ"
        cpu.build(first, 16)
        cpu.build(second, 16)
        with self.assertRaises(FileExistsError):
            cpu.build(first, 1)
        self.assertEqual(first.read_bytes(), second.read_bytes())
