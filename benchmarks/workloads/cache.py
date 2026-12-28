"""A 64-line direct-mapped, read-only cache with an on-chip trace player.

Each request consumes one rising edge on a hit or two on a miss. During
the extra cycle the cursor stays put and the backing ROM supplies both
the response and the replacement line. Counters stop at the requested
length. The trace ROM holds only addresses, with the input bit selecting
one of two streams. Set it before the first tick and hold it constant.

The low six address bits index 64 lines. Each 24-bit RAM word contains
a valid bit, a seven-bit tag and a 16-bit payload, most significant first.
All state uses a single clock with one tick per half-cycle. The first
rising edge is T1. A 48-bit sum fits every supported 32-bit read count.
"""
from contextlib import contextmanager
from pathlib import Path
import xml.etree.ElementTree as ET


LINES = 64
REQUESTS = 4096
U32_MAX = 0xFFFFFFFF


def _length(scale):
    if type(scale) is not int or not 1 <= scale <= U32_MAX // REQUESTS:
        raise ValueError("scale must give a positive 32-bit request count")
    return REQUESTS * scale


def _addresses(alternate):
    """Sixteen working sets. The trace repeats without flushing the cache."""
    for epoch in range(16):
        # Visit all 64 indices, then revisit the set in a different order.
        base = (epoch * 7 % 101) * LINES
        yield from range(base, base + LINES)
        for i in range(LINES):
            yield base + (17 * i + 13) % LINES

        # Eight short bursts contend for one line at a time. Select a more
        # local variant by changing one input bit before starting the clock.
        tags = (1, 1, 1, 0, 0, 0, 2, 2) if alternate else (1, 0, 1, 0, 0, 1, 2, 2)
        for burst in range(8):
            index = (epoch * 5 + burst * 11) % LINES
            for delta in tags:
                yield base + LINES * delta + index

        # A fixed scatter pattern mixes short strides and unrelated pages.
        for i in range(LINES):
            # Warm the start of the next pass. On the alternate stream
            # the last access is a hit. On the default stream it is a miss.
            if epoch == 15 and i >= 48:
                yield (i - 48) // (2 if alternate else 1)
                continue
            index = (i * i + 9 * epoch + 3 * i) % LINES
            page = (epoch * 11 + i * 43 + (37 if alternate else 0)) % 128
            yield page * LINES + index if i % 3 == 0 else base + index


def _word(address):
    return (address * 40503 + 173) & 0xFFFF


def expected(scale: int, alternate: bool = False) -> dict:
    """Count transitions independently on each line, with a single cold start."""
    reads = _length(scale)
    lanes = [[] for _ in range(LINES)]
    trace = tuple(_addresses(alternate))
    for address in trace:
        lanes[address % LINES].append(address)
    total = sum(map(_word, trace))
    changes = sum(a != b for lane in lanes for a, b in zip(lane, lane[1:]))
    wrap = sum(lane[-1] != lane[0] for lane in lanes)
    # Every line is visited. Its first lookup is cold exactly once. On
    # subsequent passes only an address change across the wrap is a miss.
    misses = LINES + changes * scale + wrap * (scale - 1)
    return dict(ticks=2 * (reads + misses) - 1, reads=reads, hits=reads - misses,
                misses=misses, value_sum=total * scale,
                last_word=_word(trace[-1]), filling=0, done=1)


def build(path: Path, scale: int) -> None:
    """Write a new, standalone Logisim circuit using only standard libraries."""
    limit = _length(scale)
    root = ET.Element("project", source="2.16.2.2", version="1.0")
    libraries = ("Wiring", "Gates", "Plexers", "Arithmetic", "Memory", "Base")
    for lib in libraries:
        ET.SubElement(root, "lib", name=lib, desc="#" + lib)
    ET.SubElement(root, "main", name="main")
    c = ET.SubElement(root, "circuit", name="main")

    def part(lib, name, x, y, **attrs):
        node = ET.SubElement(c, "comp", lib=lib, name=name, loc=f"({x},{y})")
        for key, value in attrs.items():
            ET.SubElement(node, "a", name=key, val=str(value))
        return node

    def wire(*points):
        for (x, y), (u, v) in zip(points, points[1:]):
            ET.SubElement(c, "wire", {"from": f"({x},{y})", "to": f"({u},{v})"})

    def title(x, y, text):
        part("Base", "Text", x, y, text=text, halign="left",
             font="Dialog bold 16", color="#164866")

    def tunnel(x, y, label, width=1, facing="east"):
        part("Wiring", "Tunnel", x, y, label=label, facing=facing, width=width)

    def out(x, y, name, width=1):
        part("Wiring", "Pin", x, y, facing="west", output="true",
             labelloc="east", width=width, label=name)

    def const(x, y, value, width=1, facing="east"):
        part("Wiring", "Constant", x, y, value=hex(value), width=width, facing=facing)

    def split(x, y, widths, facing="east"):
        branches = [i for i, size in enumerate(widths) for _ in range(size)]
        part("Wiring", "Splitter", x, y, incoming=len(branches),
             appear="center", facing=facing, fanout=len(widths),
             **{f"bit{i}": group for i, group in enumerate(branches)})

    def rom(x, y, width, data):
        node = part("Memory", "ROM", x, y, addrWidth=13, dataWidth=width, Select="high")
        words = " ".join(format(n, "x") for n in data)
        ET.SubElement(node, "a", name="contents").text = f"addr/data: 13 {width}\n{words}"
        const(x - 90, y + 60, 1, facing="north")
        wire((x - 90, y + 60), (x - 90, y + 40))

    def register(x, y, width, enable=None):
        part("Memory", "Register", x, y, width=width, Select="high", trigger="rising")
        const(x - 60, y - 10, 1)
        wire((x - 60, y - 10), (x - 30, y - 10))
        if enable:
            tunnel(x - 80, y + 40, enable)
            wire((x - 80, y + 40), (x - 50, y + 40), (x - 50, y + 10), (x - 30, y + 10))
        else:
            const(x - 60, y + 10, 1)
            wire((x - 60, y + 10), (x - 30, y + 10))
        tunnel(x - 20, y + 50, "CLK", facing="north")
        wire((x - 20, y + 50), (x - 20, y + 20))

    title(40, 40, f"1   Trace  /  {REQUESTS} requests per pass")
    part("Wiring", "Clock", 90, 230)
    wire((90, 230), (130, 230))
    tunnel(130, 230, "CLK", facing="west")
    part("Wiring", "Pin", 110, 180, label="alternate", tristate="false")
    tunnel(90, 100, "Reads", 32)
    part("Wiring", "Bit Extender", 150, 100, in_width=32, out_width=12, type="zero")
    wire((90, 100), (110, 100))
    split(210, 140, (12, 1), "west")
    wire((150, 100), (170, 100), (170, 130), (190, 130))
    wire((110, 180), (170, 180), (170, 140), (190, 140))
    rom(380, 140, 13, (*_addresses(False), *_addresses(True)))
    wire((210, 140), (240, 140))
    wire((380, 140), (410, 140), (440, 140))
    wire((410, 140), (410, 220), (610, 220), (610, 140), (690, 140))
    split(440, 140, (6, 7))
    wire((460, 130), (480, 130), (480, 100), (510, 100))
    wire((460, 140), (480, 140), (480, 170), (510, 170))
    tunnel(510, 100, "Index", 6, "west")
    tunnel(510, 170, "Tag", 7, "west")

    title(640, 40, "2   Backing store  /  8192 words")
    rom(830, 140, 16, map(_word, range(8192)))
    wire((830, 140), (860, 140), (900, 140), (900, 130), (940, 130))
    wire((860, 140), (860, 220), (890, 220))
    tunnel(890, 220, "Memory", 16, "west")
    split(960, 140, (16, 7, 1), "west")
    tunnel(900, 170, "Tag", 7)
    wire((900, 170), (920, 170), (920, 140), (940, 140))
    const(930, 190, 1, facing="north")
    wire((930, 190), (930, 150), (940, 150))
    wire((960, 140), (1020, 140))
    tunnel(1020, 140, "NewLine", 24, "west")
    title(1010, 90, "Valid  /  Tag  /  Data")

    title(40, 290, f"3   Direct map  /  {LINES} lines")
    part("Memory", "RAM", 260, 380, bus="separate", addrWidth=6, dataWidth=24, Select="high")
    tunnel(70, 350, "Index", 6)
    wire((70, 350), (90, 350), (90, 380), (120, 380))
    tunnel(80, 400, "NewLine", 24)
    wire((80, 400), (120, 400))
    tunnel(110, 460, "Fill")
    wire((110, 460), (150, 460), (150, 420))
    tunnel(190, 460, "CLK", facing="north")
    wire((190, 460), (190, 420))
    for x, value in ((170, 1), (210, 1), (230, 0)):
        const(x, 440, value, facing="north")
        wire((x, 440), (x, 420))
    wire((260, 380), (310, 380))
    split(310, 380, (16, 7, 1))
    wire((330, 370), (360, 370), (360, 330), (400, 330))
    tunnel(400, 330, "Cached", 16, "west")
    part("Arithmetic", "Comparator", 520, 390, width=7, mode="unsigned")
    wire((330, 380), (480, 380))
    tunnel(450, 420, "Tag", 7)
    wire((450, 420), (470, 420), (470, 400), (480, 400))
    part("Gates", "AND Gate", 620, 400, size=30, inputs=2)
    wire((520, 390), (590, 390))
    wire((330, 390), (360, 390), (360, 460), (550, 460), (550, 410), (590, 410))
    wire((620, 400), (650, 400))
    tunnel(650, 400, "Match", facing="west")

    title(720, 290, "4   Hold on miss  /  fill and retire on the next edge")
    tunnel(760, 340, "Done")
    part("Gates", "NOT Gate", 810, 340, size=20)
    wire((760, 340), (790, 340))
    tunnel(790, 380, "Match")
    part("Gates", "AND Gate", 890, 350, size=30, inputs=2)
    wire((810, 340), (860, 340))
    wire((790, 380), (830, 380), (830, 360), (860, 360))
    wire((890, 350), (910, 350), (990, 350))
    wire((910, 350), (910, 320), (940, 320))
    tunnel(940, 320, "Hit", facing="west")
    tunnel(940, 380, "Fill")
    wire((940, 380), (970, 380), (970, 370), (990, 370))
    part("Gates", "OR Gate", 1020, 360, size=30, inputs=2)
    wire((1020, 360), (1060, 360))
    tunnel(1060, 360, "Retire", facing="west")

    tunnel(800, 430, "Retire")
    tunnel(800, 470, "Done")
    part("Gates", "OR Gate", 890, 450, size=30, inputs=2)
    wire((800, 430), (830, 430), (830, 440), (860, 440))
    wire((800, 470), (830, 470), (830, 460), (860, 460))
    part("Gates", "NOT Gate", 940, 450, size=20)
    wire((890, 450), (920, 450))
    register(1050, 450, 1)
    wire((940, 450), (1020, 450))
    wire((1050, 450), (1090, 450), (1130, 450))
    wire((1090, 450), (1090, 490), (1120, 490))
    out(1130, 450, "filling")
    tunnel(1120, 490, "Fill", facing="west")

    title(40, 550, "5   Response  /  48-bit running sum")
    part("Plexers", "Multiplexer", 180, 620, width=16, select=1, enable="false")
    tunnel(100, 590, "Cached", 16)
    tunnel(100, 650, "Memory", 16)
    wire((100, 590), (120, 590), (120, 610), (150, 610))
    wire((100, 650), (120, 650), (120, 630), (150, 630))
    tunnel(160, 670, "Fill", facing="north")
    wire((160, 670), (160, 640))
    part("Wiring", "Bit Extender", 290, 620, in_width=16, out_width=32, type="zero")
    wire((180, 620), (210, 620), (250, 620))
    part("Arithmetic", "Adder", 390, 630, width=32)
    wire((290, 620), (350, 620))
    const(370, 590, 0, facing="south")
    wire((370, 590), (370, 610))
    register(510, 630, 32, "Retire")
    wire((390, 630), (480, 630))
    wire((510, 630), (540, 630), (570, 630))
    wire((540, 630), (540, 730), (320, 730), (320, 640), (350, 640))
    out(570, 630, "sum_low", 32)
    wire((370, 650), (370, 680))
    tunnel(370, 680, "Carry", facing="north")
    register(350, 800, 16, "Retire")
    wire((210, 620), (210, 800), (320, 800))
    wire((350, 800), (400, 800))
    out(400, 800, "last_word", 16)

    # Count adder carries only when the corresponding request retires.
    tunnel(410, 880, "Carry")
    tunnel(410, 920, "Retire")
    part("Gates", "AND Gate", 500, 900, size=30, inputs=2)
    wire((410, 880), (440, 880), (440, 890), (470, 890))
    wire((410, 920), (440, 920), (440, 910), (470, 910))
    part("Memory", "Counter", 570, 890, width=16, max="0xffff", behavior="old", trigger="rising")
    wire((500, 900), (540, 900))
    const(510, 880, 0)
    wire((510, 880), (540, 880))
    tunnel(550, 940, "CLK", facing="north")
    wire((550, 940), (550, 910))
    wire((570, 890), (610, 890))
    out(610, 890, "sum_high", 16)

    title(740, 550, f"6   Stop after {limit} reads")
    for y, control, pin in ((610, "Retire", "reads"), (730, "Hit", "hits"), (850, "Fill", "misses")):
        part("Memory", "Counter", 870, y, width=32, max=hex(U32_MAX), behavior="old", trigger="rising")
        const(810, y - 10, 0)
        wire((810, y - 10), (840, y - 10))
        tunnel(780, y + 10, control)
        wire((780, y + 10), (840, y + 10))
        tunnel(850, y + 50, "CLK", facing="north")
        wire((850, y + 50), (850, y + 20))
        wire((870, y), (900, y), (940, y))
        out(940, y, pin, 32)
    wire((900, 610), (900, 670), (940, 670))
    tunnel(940, 670, "Reads", 32, "west")
    part("Arithmetic", "Comparator", 1240, 730, width=32, mode="unsigned")
    tunnel(1150, 700, "Reads", 32)
    wire((1150, 700), (1170, 700), (1170, 720), (1200, 720))
    const(1170, 770, limit, 32)
    wire((1170, 770), (1190, 770), (1190, 740), (1200, 740))
    wire((1240, 730), (1270, 730), (1310, 730))
    out(1310, 730, "done")
    wire((1270, 730), (1270, 780), (1310, 780))
    tunnel(1310, 780, "Done", facing="west")

    ET.indent(root)
    with path.open("xb") as output:
        ET.ElementTree(root).write(output, encoding="utf-8", xml_declaration=True)


@contextmanager
def session(path: Path, engine: str):
    from vibelogisim import Project

    with Project.open(path) as doc, doc.simulate(engine=engine) as sim:
        yield sim


def start(sim, alternate: bool = False):
    sim.reset(initial={"alternate": int(alternate)})


def read(sim) -> dict:
    counters = ("reads", "hits", "misses", "last_word", "filling", "done")
    return dict(ticks=sim.ticks, value_sum=(sim.read("sum_high") << 32) | sim.read("sum_low"),
                **{name: sim.read(name) for name in counters})


def check(path: Path, engine: str, scale: int, alternate: bool = False) -> dict:
    """Check individual requests outside the timed run, including actual RAM contents."""
    from vibelogisim import Project

    final = expected(scale, alternate)
    with Project.open(path) as doc:
        c = doc.main
        if c.width_errors:
            raise AssertionError(f"Cache width conflicts: {c.width_errors}")
        ram = c.one("RAM")
        mux = c.one("Multiplexer")
        trace = c.one("ROM", dataWidth=13)
        signals = {pin.label: pin for pin in c.find("Pin", output="true")}
        signals.update(request=trace["dataOut"], index=ram["address"],
                       line=ram["dataOut"], store=ram["store"],
                       bypass=mux["select"], response=mux["output"])
        with doc.simulate(engine=engine, observe=signals) as sim:
            required = "rust" if engine == "auto" else engine
            if sim.engine != required:
                raise AssertionError(f"Expected {required}, got {sim.engine}")
            start(sim, alternate)
            return _verify(sim, ram, alternate, final)


def _verify(sim, ram, alternate, final):
    # Independent of the per-index transition count in expected(): model the
    # physical valid bit, tag and value of each line as requests complete.
    trace = tuple(_addresses(alternate))
    lines = [0] * LINES
    reads = misses = total = last = samples = sampled_requests = 0

    def sample(ticks, filling=0, *, memory=False):
        nonlocal samples
        while sim.ticks < ticks:
            stop = min(sim.ticks + 4096, ticks)
            sim.tick(stop - sim.ticks)
            if sim.ticks != stop:
                raise AssertionError(f"Requested T{stop}, reached T{sim.ticks}")
        address = trace[reads % REQUESTS]
        index = address % LINES
        target = dict(ticks=ticks, reads=reads, hits=reads - misses, misses=misses,
                      value_sum=total, last_word=last, filling=filling,
                      done=int(reads == final["reads"]), request=address, index=index,
                      line=lines[index], store=filling, bypass=filling,
                      response=_word(address) if filling else lines[index] & 0xFFFF)
        seen = read(sim)
        for key, want in target.items():
            got = seen[key] if key in seen else sim.read(key)
            if got != want:
                raise AssertionError(f"T{ticks} after {reads} reads: {key}={got}, expected {want}")
        if memory:
            contents = sim.memory(ram, count=LINES)
            for slot, (got, want) in enumerate(zip(contents, lines, strict=True)):
                if got != want:
                    raise AssertionError(f"T{ticks} line {slot}: {got:#x}, expected {want:#x}")
        samples += 1

    while reads < final["reads"]:
        address = trace[reads % REQUESTS]
        tag, index = divmod(address, LINES)
        miss = lines[index] >> 16 != (0x80 | tag)
        edge = 2 * (reads + misses)
        # Cover every access in the first working set, a changing offset in
        # later sets, pass boundaries and all of the final burst.
        inspect = (reads < 256 or reads % 257 == 0 or reads % REQUESTS < 2
                   or reads >= final["reads"] - 16)
        if inspect:
            sampled_requests += 1
            sample(edge, memory=reads % REQUESTS == 0 or reads == final["reads"] - 1)
            if miss:
                sample(edge + 1, filling=1)
                if reads == final["reads"] - 1:
                    # For a final hit, sample(edge) already checked T_done - 1.
                    sample(edge + 2, filling=1, memory=True)
        if miss:
            lines[index] = (1 << 23) | (tag << 16) | _word(address)
            misses += 1
        last = lines[index] & 0xFFFF
        total += last
        reads += 1
        if inspect:
            sample(2 * (reads + misses) - 1, memory=reads == final["reads"])

    observed = read(sim)
    if observed != final:
        raise AssertionError(f"Final state {observed} does not match transition counts {final}")
    sample(final["ticks"] + 17, memory=True)
    return dict(engine=sim.engine, sampled_requests=sampled_requests,
                samples=samples, final=observed)
