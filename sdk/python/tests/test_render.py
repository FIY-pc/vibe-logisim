"""The file SDK can draw a circuit at rest or read one exact simulation frame."""
import base64
import json
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from xml.etree import ElementTree

from vibelogisim import Project, SDKError


def wire(circuit):
    a = circuit.input("A", (40, 80))
    y = circuit.output("Y", (200, 80))
    circuit.connect(a, y)


class Render(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)

    def test_definition_draft_and_saved_png(self):
        path = self.home / "line.circ"
        svg = self.home / "line.svg"
        png = self.home / "line.PNG"
        with Project.new() as project, project.edit() as draft:
            wire(draft.main)
            revision = draft.revision
            info = draft.render(svg, scale=1)
            self.assertEqual(info["revision"], revision)
            self.assertEqual(draft.revision, revision)
            self.assertNotIn("data", info)
            self.assertNotIn("engine", info)
            self.assertIn("<title>A</title>", svg.read_text("utf-8"))
            self.assertIn("<title>Y</title>", svg.read_text("utf-8"))
            project.apply(draft)
            project.save(path)
        source = path.read_bytes()
        with Project.open(path) as project:
            meta = project.render(png, circuit="main")
            expected = (2 * info["width"], 2 * info["height"])
            self.assertEqual(expected, (meta["width"], meta["height"]))
            self.assertEqual(struct.unpack(">II", png.read_bytes()[16:24]), expected)
            other = self.home / "same.svg"
            project.main.render(other, scale=1)
            self.assertEqual(other.read_bytes(), svg.read_bytes())
        self.assertEqual(path.read_bytes(), source)

    def test_current_frame_tracks_inputs_but_stays_on_the_launch_revision(self):
        with Project.new() as p, p.edit() as draft:
            wire(draft.main)
            p.apply(draft)
            launch = p.revision
            with p.simulate(engine="rust") as run:
                run.set(A=0)
                first = self.home / "low.svg"
                run.render(first)
                run.set(A=1)
                sample = run.sample
                second = self.home / "high.svg"
                high = run.render(second)
                self.assertIs(run.sample, sample)
                self.assertEqual((high["revision"], high["engine"], high["ticks"]), (launch, "rust", 0))
                self.assertEqual(high["instance"], [])
                for path, bit in ((first, "0"), (second, "1")):
                    root = ElementTree.parse(path)
                    items = root.findall(".//{*}path")
                    wire_path, = [n for n in items if n.get("d") == "M40 80L200 80"]
                    self.assertEqual(wire_path.get("stroke"), "#00d200" if bit == "1" else "#006e00")
                    self.assertEqual([t.text for t in root.findall(".//{*}title")].count(bit), 2)
                with p.edit() as edit:
                    edit.main.input("Added", (40, 180))
                    p.apply(edit)
                self.assertNotEqual(p.revision, launch)
                third = self.home / "pinned.svg"
                self.assertEqual(run.render(third), high)
                self.assertEqual(third.read_bytes(), second.read_bytes())
                with self.assertRaises(SDKError):
                    run.render(self.home / "wrong.svg", circuit=p.main)
            with self.assertRaises(SDKError):
                run.render(self.home / "closed.png")
        self.assertFalse((self.home / "wrong.svg").exists())
        self.assertFalse((self.home / "closed.png").exists())

    def test_invalid_or_foreign_requests_never_write_a_file(self):
        dest = self.home / "render.svg"
        with Project.new() as p, Project.new() as other:
            with self.assertRaises(SDKError):
                p.render(dest, circuit=other.main)
            for value in (0, True, 1.0, 5):
                with self.assertRaises(ValueError):
                    p.render(dest, scale=value)
            with self.assertRaises(ValueError):
                p.render(dest.with_suffix(".circ"))
            with patch.object(p, "_request", return_value=dict(
                circuit="main", revision="not-current", format="svg", width=2, height=2,
                notes=[], data=base64.b64encode(b"<svg />").decode(),
            )):
                with self.assertRaises(SDKError) as error:
                    p.render(dest, circuit=p.main)
                self.assertEqual(error.exception.code, "PROTOCOL")
            self.assertEqual(list(self.home.iterdir()), [])
            with p.edit() as draft:
                wire(draft.main)
                p.apply(draft)
            dest.write_bytes(b"keep")
            with self.assertRaises(FileExistsError):
                p.render(dest)
            self.assertEqual(dest.read_bytes(), b"keep")

    def test_interrupted_write_does_not_leave_a_truncated_image(self):
        dest = self.home / "retry.png"
        with Project.new() as p, p.edit() as draft:
            wire(draft.main)
            p.apply(draft)
            original = Path.open

            def interrupt(path, mode):
                stream = original(path, mode)
                write = stream.write

                def partial(data):
                    write(data[:16])
                    raise KeyboardInterrupt

                stream.write = partial
                return stream

            with patch.object(Path, "open", interrupt), self.assertRaises(KeyboardInterrupt):
                p.render(dest)
            self.assertFalse(dest.exists())
            p.render(dest)
            self.assertGreater(dest.stat().st_size, 16)

    def test_cli_definition_and_fresh_simulation(self):
        path = self.home / "test circuit.circ"
        with Project.new() as project, project.edit() as draft:
            board = draft.add_circuit("Board")
            wire(board)
            board.place("Clock", (40, 180), library="#Wiring")
            project.apply(draft)
            project.save(path)
        source = path.read_bytes()

        def call(output, *args, code=0):
            result = subprocess.run(
                [sys.executable, "-B", "-m", "vibelogisim", "render", path, "--json",
                 "-o", output, "--circuit", "Board", *args],
                capture_output=True, text=True, encoding="utf-8", timeout=60,
            )
            self.assertEqual(result.returncode, code, (result.stdout, result.stderr))
            reply = json.loads(result.stdout)
            self.assertIs(reply["ok"], code == 0)
            return reply

        static = self.home / "电路.svg"
        live = self.home / "signal.png"
        self.assertEqual(call(static)["circuit"], "Board")
        self.assertIn("<title>A</title>", static.read_text("utf-8"))
        meta = call(live, "--set", "A=0x1", "--ticks", "3", "--scale", "1")
        self.assertEqual((meta["ticks"], meta["engine"]), (3, "rust"))
        original = live.read_bytes()
        self.assertTrue(original.startswith(b"\x89PNG\r\n\x1a\n"))
        call(live, code=2)
        self.assertEqual(live.read_bytes(), original)
        missing = self.home / "bad.png"
        for flags in (("--set", "Y=0"), ("--set", "A=1", "--set", "A=0"), ("--scale", "5"),
                      ("--ticks", "-1"), ("--set", "A=2")):
            with self.subTest(flags=flags):
                call(missing, *flags, code=2)
                self.assertFalse(missing.exists())
        self.assertEqual(path.read_bytes(), source)
