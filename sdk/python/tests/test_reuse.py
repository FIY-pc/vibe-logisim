"""Import a hand-drawn module and edit a single path through reused definitions."""
from pathlib import Path
from tempfile import TemporaryDirectory
import shutil
import unittest
import xml.etree.ElementTree as XML

from vibelogisim import Project, SDKError


def pin(name, point, width, *, output=False):
    return f'''<comp name="Pin" lib="13" loc="({point})">
      <a name="label" val="{name}"/><a name="width" val="{width}"/>
      <a name="output" val="{str(output).lower()}"/>
      <a name="tristate" val="false"/><a name="facing" val="{'west' if output else 'east'}"/>
    </comp>'''


APPEARANCE = '''<appear>
      <rect x="80" y="80" width="40" height="40" stroke="#112233"/>
      <circ-port x="76" y="86" width="8" height="8" pin="50,90"/>
      <circ-port x="76" y="106" width="8" height="8" pin="50,100"/>
      <circ-port x="115" y="85" width="10" height="10" pin="320,100"/>
      <circ-anchor x="117" y="87" width="6" height="6" facing="east"/>
    </appear>'''

DRAWING = f'''<project source="2.7.1" version="1.0">
  <lib name="13" desc="#Wiring"/>
  <lib name="0" desc="file#unrelated.circ"/>
  <main name="Notebook"/>
  <circuit name="Notebook">
    <comp name="Unused" lib="0" loc="(40,50)"/>
  </circuit>
  <circuit name="Pair">
    <a name="circuit">Pair</a>
    {pin('A', '80,90', 2)}
    {pin('B', '80,110', 2)}
    <comp name="Pack" loc="(260,90)"/>
    {pin('Y', '390,90', 4, output=True)}
    <wire from="(80,90)" to="(220,90)"/>
    <wire from="(80,110)" to="(220,110)"/>
    <wire from="(260,90)" to="(390,90)"/>
  </circuit>
  <circuit name="Pack" custom="untouched">
    <a name="circuit" val="Pack"/>
    {APPEARANCE}
    <!-- keep the mapping next to the splitter -->
    {pin('Even', '50,90', 2)}
    {pin('Odd', '50,100', 2)}
    <comp name="Splitter" loc="(200,100)" lib="13">
      <a name="facing" val="west"/><a name="fanout" val="2"/>
      <a name="incoming" val="4"/><a name="appear" val="center"/>
      <a name="bit0" val="0"/><a name="bit1" val="1"/>
      <a name="bit2" val="0"/><a name="bit3" val="1"/>
    </comp>
    {pin('Bus', '320,100', 4, output=True)}
    <wire from="(50,90)" to="(180,90)"/>
    <wire from="(50,100)" to="(180,100)"/>
    <wire from="(200,100)" to="(320,100)"/>
  </circuit>
</project>'''


class ReuseTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.folder = Path(directory.name)
        self.src = self.folder / "parts.circ"
        self.src.write_text(DRAWING, encoding="utf-8")
        self.dest = self.folder / "board.circ"

    def rejected(self, draft, operation, code="INVALID_COMMAND"):
        before = draft.revision
        with self.assertRaises(SDKError) as failure:
            operation()
        self.assertEqual(failure.exception.code, code)
        self.assertEqual(draft.revision, before)

    def assert_pack(self, circuit):
        with circuit.simulate(engine="compatibility") as run:
            for a in range(4):
                for b in range(4):
                    expected = (a & 1) | ((b & 1) << 1) | ((a & 2) << 1) | ((b & 2) << 2)
                    self.assertEqual(run.set(A=a, B=b).read("Y"), expected)

    def test_import_keeps_unknown_xml_appearance_bit_order_and_remaps_libraries(self):
        source = self.src.read_bytes()
        with Project.new() as p, p.edit() as d:
            original = d.add_circuit("Pack")
            original.input("Existing", (50, 50))
            self.rejected(d, lambda: d.import_circuit(self.src, "Pair"))
            self.rejected(d, lambda: d.import_circuit(self.src, "Pair", rename={"Unknown": "Alt"}))
            pair = d.import_circuit(self.src, "Pair", name="A & B", rename={"Pack": "Cell"})
            self.assertEqual(pair.one("Cell").definition.name, "Cell")
            self.assertEqual(d.circuit("Cell").one("Splitter").library, "0")
            self.assertEqual([c.name for c in d.circuits], ["main", "Pack", "A & B", "Cell"])
            self.assert_pack(pair)
            self.assertTrue(pair.same_net(pair.pin("A")[0], pair.one("Cell")["Even"]))
            p.apply(d)
            p.undo()
            self.assertEqual([c.name for c in p.circuits], ["main"])
            p.redo()
            p.save(self.dest)
        raw = self.dest.read_text(encoding="utf-8")
        self.assertNotIn("unrelated.circ", raw)
        self.assertIn(APPEARANCE, raw)
        self.assertIn('custom="untouched"', raw)
        self.assertIn("<!-- keep the mapping next to the splitter -->", raw)
        with Project.open(self.dest) as reopened:
            self.assert_pack(reopened.circuit("A & B"))
        self.assertEqual(source, self.src.read_bytes())

    def test_build_from_selected_definition_only(self):
        with Project.new_from_circuit(self.src, "Pair", name="My Pair") as p:
            self.assertIsNone(p.path)
            self.assertEqual(p.main.name, "My Pair")
            self.assert_pack(p.main)
            p.save(self.dest)
        with Project.open(self.dest) as p, Project.new() as new, new.edit() as d:
            self.assertEqual([c.name for c in p.circuits], ["My Pair", "Pack"])
            self.assert_pack(d.import_circuit(p.main))
            self.dest.write_bytes(self.dest.read_bytes() + b"\n")
            self.rejected(d, lambda: d.import_circuit(p.main), "EXTERNAL_CHANGE")

    def test_source_cycles_missing_children_and_aliases_never_leave_partial_definitions(self):
        with Project.new() as p, p.edit() as d:
            for name in ("Pair", "Missing"):
                self.src.write_text(DRAWING.replace('<comp name="Pack"', f'<comp name="{name}"'),
                                    encoding="utf-8")
                self.rejected(d, lambda: d.import_circuit(self.src, "Pair"))
            self.src.write_text(DRAWING, encoding="utf-8")
            self.rejected(d, lambda: d.import_circuit(self.src, "Pair", name="Pack"))
            self.assertEqual([c.name for c in d.circuits], ["main"])

    def test_destination_keeps_its_library_slots_and_unresolved_references(self):
        self.dest.write_text('''<project source="2.7.1"><lib name="0" desc="#Gates"/>
            <main name="main"/><toolbar><tool name="Pair"/></toolbar>
            <circuit name="main"/></project>''', encoding="utf-8")
        with Project.open(self.dest) as p, p.edit() as d:
            self.rejected(d, lambda: d.import_circuit(self.src, "Pair"))
            cell = d.import_circuit(self.src, "Pack")
            self.assertEqual(cell.one("Splitter").library, "1")
            p.apply(d)
            p.save()
        libraries = {l.get("name"): l.get("desc") for l in XML.parse(self.dest).findall("lib")}
        self.assertEqual(libraries, {"0": "#Gates", "1": "#Wiring"})

    def test_external_library_requires_trust_and_follows_first_save_and_history(self):
        # A referenced external circuit, and another declaration whose file does not exist.
        child = self.folder / "logic.circ"
        child.write_text(DRAWING
                         .replace('<lib name="0" desc="file#unrelated.circ"/>', '')
                         .replace('<comp name="Unused" lib="0" loc="(40,50)"/>', ''), encoding="utf-8")
        self.src.write_text('''<project source="2.7.1" version="1.0">
            <lib name="0" desc="file#old/logic.circ"/><lib name="1" desc="file#unused.circ"/>
            <main name="Use"/><circuit name="Use"><comp name="Pair" lib="0" loc="(120,160)"/>
            </circuit></project>''', encoding="utf-8")
        original = self.src.read_bytes()
        with self.assertRaises(SDKError) as e:
            Project.new_from_circuit(self.src)
        self.assertEqual(e.exception.code, "UNTRUSTED_LIBRARY")
        with Project.new() as p, p.edit() as d:
            self.rejected(d, lambda: d.import_circuit(self.src))
        dest = self.folder / "parts" / "result.circ"
        dest.parent.mkdir()
        with Project.new_from_circuit(self.src, main="Board", trust_libraries=True) as p:
            self.assertEqual(len(p.circuit("Use").one("Pair").ports), 3)
            with p.edit() as d:
                d.main.place(d.circuit("Use"), (220, 160))
                p.apply(d)
            p.save(dest)
            p.undo()
            self.assertEqual(len(p.main.components), 0)
            p.save()
            p.redo()
            p.save()
            self.assertEqual(len(p.main.components), 1)
        library, = XML.parse(dest).findall("lib")
        self.assertEqual(library.get("desc"), "file#" + str(Path("..") / "logic.circ"))
        self.assertEqual(original, self.src.read_bytes())
        new = self.folder / "recipient"
        (new / "parts").mkdir(parents=True)
        shutil.copy2(child, new / child.name)
        moved = Path(shutil.copy2(dest, new / "parts"))
        child.unlink()
        with Project.open(moved, trust_libraries=True) as recipient:
            self.assertEqual(len(recipient.circuit("Use").one("Pair").ports), 3)

    def test_nested_path_is_atomic_and_keeps_the_other_instance_wired(self):
        self.src.write_text('''<project source="2.16.2.2" version="1.0">
          <lib name="0" desc="#Wiring"/><lib name="4" desc="#Memory"/>
          <main name="main"/><circuit name="main"/></project>''', encoding="utf-8")
        with Project.open(self.src) as p, p.edit() as d:
            block = None
            for name in ("Cell", "Lane", "Processor"):
                parent = d.add_circuit(name)
                x = parent.input("D", (70, 100), width=4)
                clock = parent.input("Clock", (70, 180))
                y = parent.output("Q", (350, 100), width=4)
                if block is None:
                    part = parent.place("Register", (230, 100), library="#Memory",
                                        width="4", trigger="rising", Select="low")
                    parent.connect(x, part["d"])
                    parent.connect(clock, part["clock"])
                    parent.connect(part.out, y)
                else:
                    part = parent.place(block, (230, 100))
                    parent.connect(x, part["D"])
                    parent.connect(clock, part["Clock"])
                    parent.connect(part["Q"], y)
                block = parent
            clk = d.main.input("Clock", (70, 50))
            for name, row in (("A", 100), ("B", 260)):
                part = d.main.place(block, (300, row), label=name)
                d.main.connect(d.main.input(name, (70, row), width=4), part["D"])
                d.main.connect(part["Q"], d.main.output("Q" + name, (490, row), width=4))
                d.main.connect(clk, part["Clock"])
            p.apply(d)
            p.save()
        original = self.src.read_bytes()

        def check(doc, separate):
            self.assertEqual(len(doc.circuits), 7 if separate else 4)
            for label in ("A", "B"):
                proc = doc.main.one(label=label, at=(300, 100 if label == "A" else 260))
                self.assertTrue(doc.main.same_net(proc["D"], doc.main.pin(label)[0]))
                self.assertTrue(doc.main.same_net(proc["Clock"], doc.main.pin("Clock")[0]))
                self.assertTrue(doc.main.same_net(proc["Q"], doc.main.pin("Q" + label)[0]))
            for engine in ("rust", "compatibility"):
                with doc.simulate(engine=engine) as run:
                    run.set(A=6, B=10, Clock=0)
                    rising = run.set(Clock=1)
                    run.set(A=9, B=5)
                    falling = run.set(Clock=0)
                    self.assertEqual((rising.read("QA"), rising.read("QB")), (0 if separate else 6, 10))
                    self.assertEqual((falling.read("QA"), falling.read("QB")), (9 if separate else 6, 10))

        with Project.open(self.src) as p, p.edit() as d:
            target = d.main.one("Processor", label="A").inside.one("Lane").inside.one("Cell")
            peer = d.main.one("Processor", label="B").inside.one("Lane").inside.one("Cell")
            # The invalid leaf name fails after valid ancestors have been staged.
            self.rejected(d, lambda: target.specialize(" Bad "))
            self.assertEqual(target.definition.name, "Cell")
            check(d, False)
            copied = target.specialize("NegEdge")
            self.rejected(d, lambda: target.ports, "STALE_REVISION")
            copied.definition.one("Register").update(trigger="falling")
            self.assertEqual(peer.definition.one("Register").attributes["trigger"], "rising")
            check(d, True)
            p.apply(d)
            p.undo()
            check(p, False)
            p.redo()
            check(p, True)
            p.save(self.dest)
        self.assertEqual(original, self.src.read_bytes())
        with Project.open(self.dest) as received:
            check(received, True)
