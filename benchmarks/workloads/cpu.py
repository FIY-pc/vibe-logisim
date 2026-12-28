"""A single-cycle CPU scrolling a 16 by 16 display, made from standard parts.

Each rising edge executes one instruction. The high nibble of a ROM word is
the opcode. The remaining 12 bits hold an immediate or a branch address.
The accumulator A is 16 bits. JNZ tests its low byte. B is a 12-bit loop
counter. OUT appends A on the right, discarding the oldest (left) column.
The top pixel of each column is bit 15. The separate LED lights on execution
of HALT. The same pattern can appear much earlier, after the first round.

build() and expected() use only the standard library. Open the generated
file with session() for a timed batch or check() for a write-by-write test.
"""
from contextlib import contextmanager
import json
from pathlib import Path
from xml.etree import ElementTree as ET


_OPS = ("WAIT", "LOAD", "IN", "JNZ", "OUT", "ADD", "JMP", "DEC", "JBNZ", "HALT")


def _rounds(scale):
    # LOAD has a 12-bit immediate. Even 4088 full rounds fit the 20-bit write counter.
    if type(scale) is not int or not 1 <= scale <= 511:
        raise ValueError("scale must be an integer from 1 to 511")
    return 8 * scale


def _program(scale):
    code = (
        ("WAIT", 0), ("LOAD", _rounds(scale)),
        ("IN", 0), ("JNZ", 8),
        ("OUT", 0), ("ADD", 0x745), ("JNZ", 4), ("JMP", 11),
        ("OUT", 0), ("ADD", 0x1A5), ("JNZ", 8),
        ("DEC", 0), ("JBNZ", 2), ("HALT", 0),
    )
    return [(_OPS.index(op) << 12) | operand for op, operand in code]


def expected(scale: int, alternate: bool = False) -> dict:
    """Solve for the first positive n with seed + n * step == 0 mod 256.

    The result is independent of the assembler, ROM contents and simulation.
    A round includes IN, JNZ, DEC, JBNZ and three instructions per write.
    Only the first path needs a JMP to skip the second path.
    """
    rounds = _rounds(scale)
    seed, step = (1, 0x1A5) if alternate else (0, 0x745)
    n = (-seed * pow(step, -1, 256)) % 256 or 256
    edges = 3 + rounds * (4 + 3 * n + (not alternate))  # WAIT, LOAD, HALT
    return dict(ticks=2 * edges - 1, pc=13, a=(seed + n * step) % 65536, b=0,
                writes=rounds * n, done=1,
                columns=[(seed + j * step) % 65536 for j in range(n - 16, n)])


_LIBRARIES = {
    "Wiring": ("Clock", "Pin", "Tunnel", "Constant", "Splitter", "Bit Extender"),
    "Gates": ("AND Gate", "OR Gate"),
    "Plexers": ("Multiplexer", "Decoder"),
    "Arithmetic": ("Adder", "Comparator"),
    "Memory": ("ROM", "Register"),
    "I/O": ("Button", "DotMatrix", "LED"),
    "Base": ("Text",),
}
_LIB = {name: str(i) for i, names in enumerate(_LIBRARIES.values()) for name in names}


def _point(x, y):
    return f"({x},{y})"


class _Sheet:
    """Fixed native coordinates keep the panel and signal routes reproducible."""

    def __init__(self, project, name):
        self.node = ET.SubElement(project, "circuit", name=name)
        self.pins = {}

    def part(self, name, x, y, **attributes):
        item = ET.SubElement(self.node, "comp", name=name, loc=_point(x, y))
        if name in _LIB:
            item.set("lib", _LIB[name])
        for key, value in attributes.items():
            attribute = ET.SubElement(item, "a", name=key)
            if key in ("contents", "buttonDefinition"):
                attribute.text = str(value)
            else:
                attribute.set("val", str(value))

    def wire(self, *points):
        for (x, y), (u, v) in zip(points, points[1:]):
            if (x == u) == (y == v):
                raise ValueError(f"Invalid wire from {(x, y)} to {(u, v)}")
            ET.SubElement(self.node, "wire", {"from": _point(x, y), "to": _point(u, v)})

    def pin(self, label, x, y, bits=1, *, output=False, labelloc="north"):
        self.pins[label] = (f"{x},{y}", 5 if output else 4)
        self.part("Pin", x, y, width=bits, label=label, tristate="false", labelloc=labelloc,
                  facing="west" if output else "east", output=str(output).lower())

    def symbol(self, width, ports, labels):
        """Anchor the upper left corner. Each port names the internal pin it exposes."""
        shape = ET.SubElement(self.node, "appear")
        ET.SubElement(shape, "rect", x="50", y="50", width=str(width), height="140",
                      stroke="#203147", fill="#ecf2f9", **{"stroke-width": "2"})
        for text, x, y, size in labels:
            ET.SubElement(shape, "text", x=str(x + 50), y=str(y + 50), fill="#203147",
                          **{"font-size": str(size), "font-family": "SansSerif",
                             "text-anchor": "middle"}).text = text
        for name, (x, y) in ports.items():
            pin, r = self.pins[name]
            ET.SubElement(shape, "circ-port", pin=pin, x=str(x + 50 - r), y=str(y + 50 - r),
                          width=str(2 * r), height=str(2 * r))
        ET.SubElement(shape, "circ-anchor", x="47", y="47", width="6", height="6", facing="east")

    def const(self, x, y, value, bits=1, facing="east"):
        self.part("Constant", x, y, width=bits, value=hex(value), facing=facing)

    def tunnel(self, name, x, y, bits=1, facing="east"):
        self.part("Tunnel", x, y, label=name, width=bits, facing=facing)

    def source(self, name, x, y, bits=1):
        self.tunnel(name, x - 30, y, bits)
        self.wire((x - 30, y), (x, y))

    def sink(self, name, x, y, bits=1):
        self.tunnel(name, x + 30, y, bits, "west")
        self.wire((x, y), (x + 30, y))

    def reg(self, x, y, bits, enable=None):
        self.part("Register", x, y, width=bits, trigger="rising", Select="high")
        self.const(x - 30, y - 10, 1)
        self.const(x - 10, y - 20, 0, facing="south")
        self.const(x - 10, y + 20, 0, facing="north")
        if enable:
            self.wire((x - 30, y + 10), (x - 60, y + 10), (x - 60, y + 50))
            self.tunnel(enable, x - 60, y + 50, facing="north")
            self.wire((x - 20, y + 20), (x - 20, y + 50))
            self.tunnel("CLK", x - 20, y + 50, facing="north")

    def adder(self, x, y, bits):
        self.part("Adder", x, y, width=bits)
        self.const(x - 20, y - 20, 0, facing="south")

    def mux(self, x, y, bits, select):
        self.part("Multiplexer", x, y, width=bits, enable="false", select=1)
        self.wire((x - 20, y + 20), (x - 20, y + 50))
        self.tunnel(select, x - 20, y + 50, facing="north")

    def resize(self, x, y, source, target):
        self.part("Bit Extender", x, y, in_width=source, out_width=target, type="zero")

    def nonzero(self, x, y, bits, name):
        self.part("Comparator", x, y, width=bits, mode="unsigned")
        self.const(x - 40, y + 10, 0, bits)
        self.sink(name, x, y - 10)

    def gate(self, op, x, y, first, second, destination):
        # Leave vertical space between labels at consecutive inputs.
        invert = {f"negate{i}": "true" for i, s in enumerate((first, second)) if s.startswith("!")}
        self.part(op + " Gate", x, y, inputs=2, size=30, **invert)
        for sign, name in ((-1, first), (1, second)):
            px = x - 40 if name.startswith("!") else x - 30
            self.tunnel(name.lstrip("!"), x - 80, y + sign * 20)
            self.wire((x - 80, y + sign * 20), (x - 60, y + sign * 20),
                      (x - 60, y + sign * 10), (px, y + sign * 10))
        self.sink(destination, x, y)


def _panel(root):
    top = _Sheet(root, "main")
    top.part("Button", 130, 260, buttonDefinition=json.dumps(dict(
        version=1, width=100, height=40, radius=0.32, color="#d4e8f8", label="Start", key="Space")))
    top.pin("MODE", 130, 300, labelloc="west")
    top.part("Clock", 130, 340, highDuration=1, lowDuration=1)
    top.part("CPU", 200, 230)
    top.part("Frame", 440, 230)
    top.part("LED", 330, 80, label="DONE", labelloc="north", facing="west",
             color="#ff6b19", offcolor="#50304a")
    top.part("DotMatrix", 480, 200, matrixrows=16, matrixcols=16, dotshape="square",
             color="#13d5bb", offcolor="#1c2943", inputtype="column", persist=0)
    for y in (260, 300):
        top.wire((130, y), (200, y))
        top.wire((360, y), (440, y))
    top.wire((130, 340), (170, 340), (200, 340))
    top.wire((170, 340), (170, 400), (560, 400), (560, 370))
    top.wire((280, 230), (280, 80), (330, 80))
    for x in range(480, 640, 10):
        top.wire((x, 200), (x, 230))


_REGISTERS = {"pc": (440, 130), "a": (550, 460), "b": (550, 620), "writes": (370, 870)}


def _processor(root, scale):
    c = _Sheet(root, "CPU")
    for y, label in ((280, "START"), (320, "MODE"), (360, "CLK")):
        c.pin(label, 100, y)
        c.sink(label, 100, y)
    _fetch(c, scale)
    _datapath(c)
    _outputs(c)
    c.symbol(160, {"START": (0, 30), "MODE": (0, 70), "CLK": (0, 110),
                   "DATA": (160, 30), "WRITE": (160, 70), "DONE": (80, 0)},
             [("Start", 27, 34, 12), ("Mode", 27, 74, 12), ("Clock", 27, 114, 12),
              ("CPU", 80, 74, 20), ("Data", 135, 34, 12), ("Write", 135, 74, 12),
              ("Halt", 80, 20, 12)])


def _fetch(c, scale):
    # Next PC. The WAIT and HALT interlocks hold the register via its enable.
    c.source("PC", 160, 110, 4)
    c.const(160, 130, 1, 4)
    c.adder(200, 120, 4)
    c.wire((200, 120), (290, 120))
    c.source("IMM", 190, 200, 12)
    c.resize(230, 200, 12, 4)
    c.wire((230, 200), (260, 200), (260, 140), (290, 140))
    c.mux(320, 130, 4, "TAKE")
    c.wire((320, 130), (410, 130))
    c.reg(*_REGISTERS["pc"], 4, "STEP")
    c.wire((440, 130), (470, 130), (510, 130))
    c.wire((470, 130), (470, 80))
    c.tunnel("PC", 470, 80, 4, "south")

    # Fetch and decode. The ROM image is the only scale-dependent component.
    image = "addr/data: 4 16\n" + " ".join(f"{word:04x}" for word in _program(scale))
    c.part("ROM", 650, 130, addrWidth=4, dataWidth=16, Select="high", contents=image)
    c.const(560, 170, 1, facing="north")
    c.wire((650, 130), (690, 130))
    c.part("Splitter", 690, 130, incoming=16, fanout=2, appear="center",
           **{f"bit{i}": int(i >= 12) for i in range(16)})
    c.wire((710, 120), (730, 120), (730, 80))
    c.tunnel("IMM", 730, 80, 12, "south")
    c.wire((710, 130), (770, 130), (770, 310), (820, 310))
    c.part("Decoder", 820, 310, select=4, enable="false", tristate="false")
    for i, op in enumerate(_OPS):
        x = 860 + 10 * min(i, 9 - i)
        y = 150 + 10 * i
        end = 60 + 30 * i
        c.wire((840, y), (x, y), (x, end), (940, end))
        c.tunnel(op, 940, end, facing="west")

    c.gate("OR", 360, 290, "!WAIT", "START", "RUN")
    c.gate("AND", 590, 290, "RUN", "!HALT", "STEP")
    c.gate("OR", 360, 370, "ADD", "IN", "WA")
    c.gate("OR", 590, 370, "LOAD", "DEC", "WB")


def _datapath(c):
    # A gets a zero-extended mode bit or the low 16 bits of A + immediate.
    c.tunnel("A", 240, 410, 16)
    c.wire((240, 410), (260, 410), (260, 440), (280, 440))
    c.source("IMM", 190, 460, 12)
    c.resize(230, 460, 12, 16)
    c.wire((230, 460), (280, 460))
    c.adder(320, 450, 16)
    c.wire((320, 450), (410, 450))
    c.source("MODE", 190, 540)
    c.resize(230, 540, 1, 16)
    c.wire((230, 540), (370, 540), (370, 470), (410, 470))
    c.mux(440, 460, 16, "IN")
    c.wire((440, 460), (520, 460))
    c.reg(*_REGISTERS["a"], 16, "WA")
    c.wire((550, 460), (610, 460), (670, 460))
    c.wire((610, 460), (610, 510))
    c.tunnel("A", 610, 510, 16, "north")
    c.pin("DATA", 670, 460, 16, output=True)
    c.tunnel("A", 790, 400, 16)
    c.wire((790, 400), (800, 400), (800, 450), (810, 450))
    c.resize(850, 450, 16, 8)
    c.wire((850, 450), (900, 450))
    c.nonzero(940, 460, 8, "ANZ")

    # B is loaded once and decremented modulo 4096 at the end of each round.
    c.source("B", 280, 600, 12)
    c.const(280, 620, 0xFFF, 12)
    c.adder(320, 610, 12)
    c.wire((320, 610), (410, 610))
    c.tunnel("IMM", 300, 690, 12)
    c.wire((300, 690), (370, 690), (370, 630), (410, 630))
    c.mux(440, 620, 12, "LOAD")
    c.wire((440, 620), (520, 620))
    c.reg(*_REGISTERS["b"], 12, "WB")
    c.sink("B", 550, 620, 12)
    c.source("B", 900, 610, 12)
    c.nonzero(940, 620, 12, "BNZ")

    c.gate("AND", 220, 770, "JNZ", "ANZ", "JA")
    c.gate("AND", 450, 770, "JBNZ", "BNZ", "JB")
    c.gate("OR", 680, 770, "JA", "JB", "COND")
    c.gate("OR", 910, 770, "COND", "JMP", "TAKE")


def _outputs(c):
    # Count actual writes. Register HALT separately to distinguish fetching it
    # from executing it. Neither register is on the branch decision path.
    c.source("COUNT", 170, 860, 20)
    c.const(170, 880, 1, 20)
    c.adder(210, 870, 20)
    c.wire((210, 870), (340, 870))
    c.reg(*_REGISTERS["writes"], 20, "OUT")
    c.sink("COUNT", 370, 870, 20)
    c.source("OUT", 600, 870)
    c.pin("WRITE", 600, 870, output=True)
    c.source("HALT", 830, 870)
    c.reg(860, 870, 1)
    c.const(830, 880, 1)
    c.wire((840, 890), (840, 920))
    c.tunnel("CLK", 840, 920, facing="north")
    c.wire((860, 870), (940, 870))
    c.pin("DONE", 940, 870, output=True)


def _frame(root):
    c = _Sheet(root, "Frame")
    for label, x, width in (("DATA", 100, 16), ("WRITE", 380, 1), ("CLK", 660, 1)):
        c.pin(label, x, 50, width)
        c.sink(label, x, 50, width)
    # Shift left on the display. The newest word enters the first stage, C15.
    for row in range(4):
        y = 170 + row * 180
        c.tunnel("DATA" if row == 0 else f"Row{row}", 110, y, 16)
        c.tunnel("WRITE", 110, y + 50)
        c.tunnel("CLK", 110, y + 80)
        data, write, clock = 110, 110, 110
        for stage in range(4):
            x = 220 + 190 * stage
            c.wire((data, y), (x - 30, y))
            c.reg(x, y, 16)
            c.wire((write, y + 50), (x - 50, y + 50), (x - 50, y + 10), (x - 30, y + 10))
            c.wire((clock, y + 80), (x - 20, y + 80), (x - 20, y + 20))
            c.wire((x, y), (x + 20, y), (x + 20, y - 50), (x + 50, y - 50))
            c.pin(f"C{15 - 4 * row - stage}", x + 50, y - 50, 16, output=True)
            data, write, clock = x + 20, x - 50, x - 20
        if row < 3:
            c.sink(f"Row{row + 1}", data, y, 16)
    c.symbol(230, {"DATA": (0, 30), "WRITE": (0, 70), "CLK": (120, 140),
                   **{f"C{i}": (40 + i * 10, 0) for i in range(16)}},
             [("Data", 25, 34, 12), ("Write", 25, 74, 12), ("Clock", 120, 128, 12),
              ("Frame", 125, 69, 20), ("16 x 16", 125, 91, 13)])


def build(path: Path, scale: int):
    """Create a new circuit without replacing an existing drawing."""
    root = ET.Element("project", source="2.16.2.2", version="1.0")
    for i, name in enumerate(_LIBRARIES):
        ET.SubElement(root, "lib", name=str(i), desc="#" + name)
    ET.SubElement(root, "main", name="main")
    _panel(root)
    _processor(root, scale)
    _frame(root)
    ET.indent(root)
    with path.open("xb") as target:
        ET.ElementTree(root).write(target, encoding="utf-8", xml_declaration=True)


@contextmanager
def _opened(path, engine):
    from vibelogisim import Project

    with Project.open(path) as project:
        top = project.main
        cpu = top.one("CPU").inside
        observed = {name: cpu.one("Register", at=at).out for name, at in _REGISTERS.items()}
        observed["done"] = top.one("LED")[0]
        matrix = top.one("DotMatrix")
        for i, port in enumerate(matrix.ports):
            observed[f"c{i}"] = port
        with project.simulate(engine=engine, observe=observed) as sim:
            yield sim, matrix


@contextmanager
def session(path: Path, engine: str):
    """Observe CPU registers, LED and the physical inputs of the matrix."""
    with _opened(path, engine) as (sim, _):
        yield sim


def start(sim, alternate: bool = False):
    """Press Space before T1. Only WAIT samples the button, so it can stay held."""
    sim.reset(initial={"MODE": int(alternate)})
    sim.set(Space=1)


def read(sim) -> dict:
    state = {key: sim.read(key) for key in ("pc", "a", "b", "writes", "done")}
    return dict(ticks=sim.ticks, **state, columns=[sim.read(f"c{i}") for i in range(16)])


def _verify(sim, wanted, matrix=None):
    actual = read(sim)
    if actual != wanted:
        raise AssertionError(f"CPU at T{sim.ticks} expected {wanted}, got {actual}")
    if matrix is not None:
        # Device state uses rows, MSB first. The sampled wires use columns.
        rows = tuple("".join(str((word >> bit) & 1) for word in wanted["columns"])
                     for bit in reversed(range(16)))
        received = sim.matrix(matrix)
        if rows != received:
            raise AssertionError(f"Display at T{sim.ticks} expected {rows}, got {received}")
    return actual


def check(path: Path, engine: str, scale: int, alternate: bool = False) -> dict:
    """Untimed validation. Sample every OUT, including repeated frames.

    Use a small scale for this pass. Unlike a timed run this makes a separate
    SDK call for each word and releases Space after a single rising edge.
    """
    goal = expected(scale, alternate)
    with _opened(path, engine) as (sim, matrix):
        requested = "rust" if engine == "auto" else engine
        if sim.engine != requested:
            raise AssertionError(f"Requested {engine}, selected {sim.engine}")

        blank = dict(ticks=0, pc=0, a=0, b=0, writes=0, done=0, columns=[0] * 16)
        sim.tick(26)
        _verify(sim, dict(blank, ticks=26), matrix)
        start(sim, alternate)
        _verify(sim, blank, matrix)
        sim.tick()
        sim.set(Space=0)
        _verify(sim, dict(blank, ticks=1, pc=1))
        sim.tick(2)
        rounds = _rounds(scale)
        _verify(sim, dict(blank, ticks=3, pc=2, b=rounds))

        # Count operations forward, independently of the closed-form halt time.
        pc, step = (9, 0x1A5) if alternate else (5, 0x745)
        columns = [0] * 16
        writes, ticks = 0, 3
        for remaining in range(rounds, 0, -1):
            word = int(alternate)
            for _ in range(256):
                ticks += 6  # IN or ADD, conditional branch, OUT
                sim.tick(ticks - sim.ticks)
                writes += 1
                columns = columns[1:] + [word]
                _verify(sim, dict(ticks=ticks, pc=pc, a=word, b=remaining,
                                  writes=writes, done=0, columns=columns))
                word = (word + step) & 0xFFFF
                if (word & 0xFF) == 0:
                    break
            else:
                raise AssertionError("Reference sequence did not reach zero within one period")
            ticks += 8 if alternate else 10  # ADD, JNZ, optional JMP, DEC, JBNZ

        sim.tick(ticks + 1 - sim.ticks)
        before = _verify(sim, dict(goal, ticks=goal["ticks"] - 1, done=0), matrix)
        sim.tick()
        final = _verify(sim, goal, matrix)
        sim.set(MODE=int(not alternate), Space=1)
        sim.tick(64)
        held = _verify(sim, dict(goal, ticks=goal["ticks"] + 64), matrix)
        return dict(engine=sim.engine, final=final, before=before, held=held,
                    writes_checked=writes)
