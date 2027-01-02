"""End-to-end tests. Use the local SDK binary and real compatibility bridges."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile
import unittest

from compatibility_readers import installed
from vibelogisim import Project, SDKError, WaitTimeout


def pin(x, y, name, output=False, width=1):
    return f'''<comp lib="0" name="Pin" loc="({x},{y})">
      <a name="output" val="{str(output).lower()}"/><a name="label" val="{name}"/>
      <a name="width" val="{width}"/><a name="tristate" val="false"/>
      <a name="facing" val="{'west' if output else 'east'}"/></comp>'''


class SDKTests(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path = Path(d.name) / "线路 α.circ"

    def write(self, body, version="2.16.2.2", libraries=""):
        self.path.write_text(f'''<project source="{version}" version="1.0">
        <lib name="0" desc="#Wiring"/><lib name="1" desc="#Gates"/>{libraries}
        <main name="main"/><!-- keep me --><circuit name="main">{body}</circuit>
        </project>''', encoding="utf-8")

    def test_inspect_does_not_load_missing_external_libraries(self):
        self.write(pin(-20, 40, "A") + '<comp lib="ext" name="Cell" loc="(40,40)"/>',
                   libraries='<lib name="ext" desc="file#absent.circ"/>')
        before = self.path.read_bytes()
        with Project.inspect(self.path) as drawing:
            self.assertEqual("file#absent.circ", drawing.libraries["ext"])
            self.assertEqual("ext", drawing.main.one("Cell").library)
            self.assertEqual((-20, 40), drawing.main.pin("A").location)
            for action in (drawing.simulate, lambda: drawing.main.pin("A").ports):
                with self.assertRaises(SDKError) as exc:
                    action()
                self.assertEqual("STRUCTURE_ONLY", exc.exception.code)
        with self.assertRaises(SDKError) as exc:
            Project.open(self.path)
        self.assertEqual("UNTRUSTED_LIBRARY", exc.exception.code)
        self.assertEqual(before, self.path.read_bytes())

    def test_text_measurement_is_lazy_and_reuses_connections(self):
        from unittest.mock import patch

        body = (pin(60, 80, "A") + pin(260, 80, "Y", True)
                + '<wire from="(60,80)" to="(260,80)"/>'
                + '<comp lib="6" name="Text" loc="(140,180)">'
                  '<a name="text" val="wide caption"/></comp>')
        self.write(body, libraries='<lib desc="#Base" name="6"/>')
        for measure_first in (False, True):
            with self.subTest(measure_first=measure_first), Project.open(self.path) as doc:
                c = doc.main
                with patch.object(doc, "_request", wraps=doc._request) as request:
                    if not measure_first:
                        self.assertEqual(c.pin("Y")[0].source, c.pin("A").out)
                    box = c.one("Text").bounds
                    self.assertGreater(box[2], 20)
                    self.assertEqual(c.pin("Y")[0].source, c.pin("A").out)
                    self.assertEqual(c.one("Text").bounds, box)
                    modes = [call.kwargs["mode"] for call in request.call_args_list
                             if call.args[0] == "observe"]
                    self.assertEqual(modes, ["layout"] if measure_first else ["electrical", "layout"])

    def test_keep_tap_old_run_undo_and_reopen(self):
        self.write(pin(60, 80, "A") + pin(60, 180, "B") + pin(260, 80, "Copy", True)
                   + pin(260, 180, "Y", True) + '''
                   <wire from="(60,80)" to="(260,80)"/>
                   <wire from="(160,80)" to="(160,180)"/>
                   <wire from="(160,180)" to="(260,180)"/>''')
        original = self.path.read_bytes()
        with Project.open(self.path) as project, project.simulate() as old:
            initial = project.revision
            self.assertEqual(old.set(A=1, B=0).read("Y"), 1)
            with project.edit() as change:
                c = change.main
                self.assertEqual(4, len(c.components))
                self.assertEqual(3, len(c.wires))
                y = c.pin("Y")[0]
                self.assertEqual({"Copy", "A", "Y"},
                                 {b.port.component.label for b in y[0].contacts})
                self.assertTrue(c.same_net(c.pin("Copy")[0], y))
                c.replace_input(y, c.pin("B").out)
                self.assertFalse(c.width_errors)
                self.assertFalse(c.same_net(y, c.pin("A")[0]))
                self.assertTrue(c.same_net(y, c.pin("B")[0]))
                with change.simulate() as run:
                    self.assertEqual(run.set(A=1, B=0).read("Y"), 0)
                    self.assertEqual(run.read("Copy"), 1)
                self.assertFalse(project.dirty)
                self.assertEqual(project.revision, initial)
                change.main.pin("Copy").update(label="保留")
                project.apply(change)
            changed = project.revision
            self.assertNotEqual(initial, changed)
            self.assertEqual(old.revision, initial)
            self.assertEqual(old.set(A=0, B=1).read("Y"), 0)
            self.assertEqual(self.path.read_bytes(), original)
            project.undo()
            self.assertEqual(project.revision, initial)
            project.redo()
            self.assertEqual(project.revision, changed)
            project.save()
            self.assertFalse(project.dirty)
        self.assertIn(b"<!-- keep me -->", self.path.read_bytes())
        with Project.open(self.path) as p, p.simulate() as run:
            self.assertEqual(p.revision, changed)
            self.assertEqual(run.set(A=0, B=1).read("Y"), 1)
            self.assertEqual(run.read("保留"), 0)

    def test_timeout_and_unknown_bits_across_runtimes(self):
        for version, engine in (("2.15.0.2", "rust"), ("2.15.0.2", "compatibility"),
                                ("2.16.0", "auto"), ("2.16.0", "compatibility"),
                                ("2.7.1", "auto")):
            if not installed(version):
                continue
            with self.subTest(version=version, engine=engine):
                self.write('''<comp lib="0" name="Clock" loc="(100,60)"/>
                           <comp lib="0" name="Clock" loc="(100,100)"/>'''
                           + pin(100, 140, "Open", True, 4), version)
                with Project.open(self.path) as p:
                    c = p.main
                    probes = {"a": c.one("Clock", at=(100, 60))[0],
                              "b": c.one("Clock", at=(100, 100))[0], "open": c.pin("Open")}
                    with p.simulate(observe=probes, engine=engine) as s:
                        self.assertEqual(s.engine, "rust" if engine == "auto" else engine)
                        self.assertEqual("xxxx", s.bits("open"))
                        with self.assertRaises(SDKError):
                            s.read("open")
                        self.assertEqual(s.until("a", 0, limit=0).ticks, 0)
                        edge = s.next_edge("a", "b", limit=1)
                        self.assertEqual(("a", "b"), edge.matches)
                        self.assertEqual(0, edge.before.read("a"))
                        self.assertEqual(1, edge.after.read("a"))
                        with self.assertRaises(WaitTimeout):
                            s.until("open", 0, limit=2)
                        self.assertEqual(3, s.ticks)
                        self.assertEqual(4, s.until_change("a", limit=1).ticks)
                        self.assertEqual(0, s.reset().ticks)
                        self.assertEqual(edge.after, s.tick())
                        self.assertFalse(p.dirty)

    def test_subcircuit_probes_have_distinct_paths_and_atomic_drives(self):
        self.write('''<comp name="copy" loc="(200,100)"/><comp name="copy" loc="(200,160)"/>'''
                   + pin(120, 100, "A") + pin(120, 160, "B") + '''
                   </circuit><circuit name="copy"><appear>
                   <circ-anchor x="97" y="97" width="6" height="6" facing="east"/>
                   <circ-port pin="110,70" x="95" y="95" width="10" height="10"/>
                   <circ-port pin="40,70" x="16" y="96" width="8" height="8"/></appear>'''
                   + pin(40, 70, "D") + pin(110, 70, "Q", True)
                   + '<wire from="(40,70)" to="(110,70)"/>')
        with Project.open(self.path) as p:
            with self.assertRaises(SDKError):
                p.main.one("copy")
            one, two = [i.inside.pin("Q") for i in p.main.find("copy")]
            with self.assertRaises(SDKError):
                p.simulate(observe={"noInstance": p.circuit("copy").pin("Q")})
            for engine in ("rust", "compatibility"):
                with p.simulate(observe={"one": one, "two": two}, engine=engine) as s:
                    first = s.set(A=1, B=0)
                    self.assertEqual((first.read("one"), first.read("two")), (1, 0))
                    with self.assertRaises(SDKError):
                        s.set(A=0, B=2)
                    self.assertEqual(s.sample, first)
                    self.assertEqual(s.set(A=0, B=1).read("two"), 1)
                    self.assertEqual(s.read("one"), 0)
                    self.assertEqual(first.read("one"), 1)
                    self.assertEqual(s.ticks, 0)
                    with self.assertRaises(SDKError):
                        s.tick()

    def test_one_run_owner_and_shareable_immutable_samples(self):
        self.write('<comp lib="0" name="Clock" loc="(80,80)"/>')
        with Project.open(self.path) as p, ThreadPoolExecutor(max_workers=1) as worker:
            with p.simulate(observe={"clk": p.main.one("Clock")[0]}) as s:
                before = s.sample
                with self.assertRaises(SDKError) as caught:
                    worker.submit(s.tick).result()
                self.assertEqual("RUN_OWNER", caught.exception.code)
                self.assertEqual(0, s.ticks)
                self.assertEqual(1, s.tick().read("clk"))
                self.assertEqual(0, worker.submit(before.read, "clk").result())
                with self.assertRaises(TypeError):
                    before.signals["clk"] = "1"

    def test_read_only_foreign_draft_and_stale_even_after_undo(self):
        self.write(pin(60, 80, "A"))
        with Project.open(self.path) as p, p.edit() as stale, p.edit() as edit:
            with self.assertRaises(SDKError):
                p.main.pin("A").update(label="oops")
            with self.assertRaises(SDKError):
                stale.main.remove(edit.main.pin("A"))
            stale.main.pin("A").update(label="D")
            edit.main.pin("A").update(label="B")
            p.apply(edit)
            p.undo()
            with self.assertRaises(SDKError) as caught:
                p.apply(stale)
            self.assertEqual("STALE_REVISION", caught.exception.code)
            self.assertEqual(p.main.pin("A").label, "A")
            self.assertFalse(p.dirty)

    def test_simulation_errors_keep_input_names_values_and_widths(self):
        self.write(pin(60, 80, "高位") + pin(260, 80, "结果", True)
                   + '<wire from="(60,80)" to="(260,80)"/>')
        with Project.open(self.path) as project:
            for engine, overflow in (
                ("rust", "Value 2 exceeds the 1-bit range of input 高位"),
                ("compatibility", "Value 2 exceeds the 1-bit port range"),
            ):
                with self.subTest(engine=engine), project.simulate(engine=engine) as sim:
                    for action, reason in (
                        (lambda: sim.set(高位=2), overflow),
                        (lambda: sim.set(不存在=1), "Input not found: 不存在"),
                        (sim.tick, "no built-in clock"),
                    ):
                        with self.subTest(reason=reason), self.assertRaisesRegex(SDKError, reason) as caught:
                            action()
                        self.assertEqual("SIMULATION", caught.exception.code)
                    sim.set(高位=1)
                    self.assertEqual(sim.read("结果"), 1)

    def test_no_overwrite_and_no_implicit_save(self):
        self.write(pin(60, 80, "A"))
        original = self.path.read_bytes()
        other = self.path.with_name("existing.circ")
        other.write_bytes(b"protected")
        with Project.open(self.path) as p:
            with p.edit() as edit:
                edit.main.remove(edit.main.pin("A"))
            self.assertEqual(p.main.pin("A").label, "A")
            with self.assertRaisesRegex(SDKError, "destination already exists") as caught:
                p.save(other)
            self.assertEqual("EXTERNAL_CHANGE", caught.exception.code)
            with p.edit() as edit:
                edit.main.pin("A").update(label="B")
                p.apply(edit)
            self.path.write_bytes(original + b" ")
            with self.assertRaisesRegex(SDKError, "source file has changed") as caught:
                p.save()
            self.assertEqual("EXTERNAL_CHANGE", caught.exception.code)
        self.assertEqual(self.path.read_bytes(), original + b" ")
        self.assertEqual(other.read_bytes(), b"protected")

    def test_external_dependencies_need_consent_and_are_rechecked(self):
        self.write(pin(60, 80, "D"))
        lib = self.path.with_name("lib.circ")
        self.path.rename(lib)
        self.write(pin(60, 80, "A"), libraries='<lib name="7" desc="file#lib.circ"/>')
        with self.assertRaises(SDKError) as caught:
            Project.open(self.path)
        self.assertEqual("UNTRUSTED_LIBRARY", caught.exception.code)
        with Project.open(self.path, trust_libraries=True) as p, p.edit() as draft:
            draft.main.pin("A").update(label="B")
            lib.write_bytes(lib.read_bytes() + b" ")
            with self.assertRaises(SDKError) as caught:
                p.apply(draft)
            self.assertEqual("LIBRARIES", caught.exception.code)
            self.assertFalse(p.dirty)
