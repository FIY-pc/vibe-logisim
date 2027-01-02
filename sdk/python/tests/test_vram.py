"""Video memory is instance state. Its five external wires remain observable."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from vibelogisim import Project, SDKError, Simulation, Vram


class VideoScreens(unittest.TestCase):
    def test_fixed_layout_and_empty_custom_panel_share_a_carrier_without_node(self):
        with Project.new() as project, project.edit() as draft, \
                patch("subprocess.run", side_effect=AssertionError("unexpected external validator")):
            io = draft.main.peripherals
            pixels = io.pixel_screen((300, 200), screen=dict(x=-131070, y=131070, extent=40))
            text = io.text_screen((300, 500), screen=dict(x=0, y=-0.5, extent=65535))
            mouse = io.mouse((100, 100))
            for screen in (pixels, text):
                mouse.attach(screen)
                with screen.edit() as drawing:
                    drawing["screen"]["extent"] = 240.5
                self.assertEqual(screen.drawing["screen"]["extent"], 240.5)
                self.assertEqual(mouse.mapping["attachment"]["screenId"], screen.drawing["screenId"])
            panel = io.display((300, 800), inputs=dict(Addr=12, Data=8, WE=1, Clk=1, Clr=1))
            self.assertIsNone(panel.vram)
            with pixels.edit() as drawing:
                del drawing["vram"]
                drawing["layers"] = [dict(id="value", kind="text", x=0, y=0, size=14,
                                          content="{Data:02X}", color="#123456")]
            self.assertIsNone(pixels.vram)
            revision = draft.revision
            with self.assertRaisesRegex(SDKError, "Undefined input Unknown"):
                pixels.update_layer("value", content="{Unknown}")
            self.assertEqual(draft.revision, revision)

    def test_display_coordinates_are_checked_before_placement(self):
        with Project.new() as project, project.edit() as draft:
            io = draft.main.peripherals
            revision = draft.revision
            for make, at, options in (
                (io.pixel_screen, (265, 150), {}),
                (io.text_screen, (260, 155), {}),
                (io.display, (-35, 150), dict(inputs=dict(A=1))),
            ):
                with self.subTest(at=at), self.assertRaisesRegex(SDKError, "10-unit grid") as err:
                    make(at, **options)
                self.assertEqual(err.exception.code, "INVALID_COMMAND")
                self.assertIn(str(at), str(err.exception))
                self.assertEqual(draft.revision, revision)

    def test_invalid_memory_screen_options_leave_the_draft_intact(self):
        with Project.new() as project, project.edit() as draft:
            screen = draft.main.peripherals.text_screen((300, 200))
            with screen.edit() as drawing:
                drawing["screenId"] = "A-" * 32
                drawing["assets"] = {"icon": "images/icon.png"}
            original, revision = screen.drawing, draft.revision
            for change in (
                dict(screen=None), dict(screen=[0, 0, 80]), dict(screen=dict(x=1, extent=80)),
                dict(screen=dict(x=True, y=0, extent=80)), dict(screen=dict(x=0, y=131071, extent=80)),
                dict(screen=dict(x=0, y=0, extent=65536)), dict(screen=dict(x=0, y=0, extent="40")),
                dict(screenId=""), dict(screenId="a" * 65), dict(screenId="a_b"), dict(screenId=42),
                dict(assets=[]), dict(assets={"": "pic.png"}), dict(assets={"pic": "../pic.png"}),
                dict(assets={"pic": "sub\\file.png"}), dict(assets={"pic": "sub//file.png"}),
                dict(assets={"pic": "file:pic.png"}), dict(assets={"pic": "a\nb.png"}),
                dict(layers=[{}]), dict(update={"onChange": "Clk"}), dict(version=True, screenId="new"),
            ):
                with self.subTest(change=change):
                    with self.assertRaises(SDKError) as error:
                        with screen.edit() as drawing:
                            drawing.update(change)
                    self.assertEqual(error.exception.code, "DISPLAY")
                    self.assertEqual(draft.revision, revision)
                    self.assertEqual(screen.drawing, original)

    def test_sizes_ports_and_failed_edits(self):
        with Project.new() as project, project.edit() as draft:
            io = draft.main.peripherals
            for index, (create, width, height, bits, size, address) in enumerate((
                (io.pixel_screen, 32, 32, 1, [160, 160], 10),
                (io.pixel_screen, 64, 64, 8, [192, 192], 12),
                (io.pixel_screen, 128, 64, 4, [256, 128], 13),
                (io.pixel_screen, 128, 96, 16, [256, 192], 14),
                (io.text_screen, 32, 16, 8, [256, 256], 9),
                (io.text_screen, 40, 25, 16, [320, 400], 10),
                (io.text_screen, 80, 25, 8, [640, 400], 11),
            )):
                screen = create((400, 200 + 250 * index), width=width, height=height, bits=bits)
                self.assertEqual(screen.drawing["size"], size)
                self.assertEqual(list(screen.signals), ["Addr", "Data", "WE", "Clk", "Clr"])
                self.assertEqual([pin.width for pin in screen.signals.values()], [address, bits, 1, 1, 1])
            revision = draft.revision
            for invalid in (
                lambda: io.pixel_screen((700, 100), height=32),
                lambda: io.pixel_screen((700, 100), bits=True),
                lambda: io.text_screen((700, 100), bits=4),
                lambda: io.text_screen((700, 100), screen=dict(x=70, y=20, extent=39)),
            ):
                with self.assertRaises(SDKError) as error:
                    invalid()
                self.assertEqual(error.exception.code, "DISPLAY")
            with self.assertRaises(SDKError):
                with screen.edit() as drawing:
                    drawing["size"] = [320, 400]
            self.assertEqual(revision, draft.revision)

    def test_defaults_mouse_crop_and_panel_survive_save(self):
        with TemporaryDirectory() as root:
            path = Path(root) / "screen.circ"
            with Project.new() as project, project.edit() as draft:
                io = draft.main.peripherals
                screen = io.pixel_screen((300, 200))
                io.text_screen((300, 500))
                io.display((300, 800), inputs=dict(Addr=12, Data=8, WE=1, Clk=1, Clr=1))
                io.mouse((180, 150)).attach(screen)
                with screen.edit() as drawing:
                    drawing["screen"] = dict(x=90, y=-50, extent=384)
                project.apply(draft)
                project.save(path)
            with Project.open(path) as project:
                io = project.main.peripherals
                pixels, text, panel = io.displays
                self.assertEqual(pixels.vram, Vram(kind="pixel", width=64, height=64, bits=8))
                self.assertEqual(text.vram, Vram(kind="text", width=40, height=25, bits=8))
                self.assertEqual(pixels.kind, panel.kind)
                self.assertIsNone(panel.vram)
                self.assertEqual(pixels.drawing["screen"]["extent"], 384)
                self.assertEqual(io.mice.one().mapping["attachment"], dict(
                    screenId=pixels.drawing["screenId"], x=0, y=0, width=192, height=192))

    def test_decode_requires_one_complete_frame(self):
        run = Mock()
        for bits, cell, value in ((1, "1", 1), (4, "f", 15), (8, "a5", 165), (16, "f041", 0xf041)):
            screen = Mock(vram=Vram(kind="pixel", width=32, height=32, bits=bits))
            raw = "0" * len(cell) * 1023 + cell
            run._device.return_value = raw
            self.assertEqual(Simulation.vram(run, screen), (0,) * 1023 + (value,))
            run._device.assert_called_with(screen, "vram")
            for bad in (None, raw[1:], raw + "0", raw[:-1] + ("2" if bits == 1 else "g")):
                run._device.return_value = bad
                with self.assertRaises(SDKError) as error:
                    Simulation.vram(run, screen)
                self.assertEqual(error.exception.code, "PROTOCOL")

    def test_last_character_belongs_to_the_selected_instance(self):
        with Project.new() as project, project.edit() as draft:
            board = draft.add_circuit("Board")
            screen = board.peripherals.text_screen((300, 100), bits=16)
            pins = screen.signals
            for y, label, width, data in ((100, "Addr", "10", "0x3e7"), (120, "Data", "16", "0x1e41")):
                source = board.place("Constant", (180, y), library="#Wiring", width=width, value=data)
                board.connect(source.out, pins[label])
            board.connect(board.place("Button", (180, 140), library="#I/O").out, pins["WE"])
            board.connect(board.input("Tick", (180, 160)), pins["Clk"])
            clock = draft.main.place("Clock", (100, 100), library="#Wiring")
            for y in (100, 300):
                chip = draft.main.place(board, (300, y))
                self.assertEqual(len(chip.inputs), 1)
                draft.main.connect(clock.out, chip["Tick"])
            project.apply(draft)
            a, b = [part.inside for part in project.main.find("Board")]
            left, right = [item.peripherals.displays.one() for item in (a, b)]
            for engine in ("rust", "compatibility"):
                with project.simulate(engine=engine, drives={"write": a.one("Button")},
                                      observe=left.signals) as run:
                    run.set(write=1)
                    sample = run.tick()
                    self.assertEqual(sample.read("Addr"), 999)
                    self.assertEqual(run.vram(left), (0,) * 999 + (0x1e41,))
                    self.assertEqual(run.vram(right), (0,) * 1000)
                    with TemporaryDirectory() as out:
                        one, two = Path(out) / "first.svg", Path(out) / "second.svg"
                        if engine == "rust":
                            first = run.render(one, circuit=a)
                            second = run.render(two, circuit=b)
                            self.assertNotEqual(first["instance"], second["instance"])
                            self.assertEqual((first["ticks"], second["ticks"]), (1, 1))
                            self.assertIn('fill="#ffff55"', one.read_text("utf-8"))
                            self.assertIn('fill="#0000aa"', one.read_text("utf-8"))
                            self.assertIn("<title>A</title>", one.read_text("utf-8"))
                            self.assertNotIn("<title>A</title>", two.read_text("utf-8"))
                            self.assertEqual(run.vram(left)[-1], 0x1e41)
                            with self.assertRaises(SDKError):
                                run.render(one, circuit=project.circuit("Board"))
                        else:
                            with self.assertRaisesRegex(SDKError, "engine='rust'"):
                                run.render(one, circuit=a)
                            self.assertFalse(one.exists())
                    self.assertIs(run.sample, sample)
                    with self.assertRaises(SDKError) as error:
                        run.received(left)
                    self.assertEqual(error.exception.code, "UNSUPPORTED_DEVICE")
                    run.reset()
                    self.assertEqual(run.vram(left), (0,) * 1000)

    def test_local_oscillators_are_isolated_on_an_intact_chip_symbol(self):
        with Project.new() as project, project.edit() as draft:
            board = draft.add_circuit("Board")
            panel = board.peripherals.pixel_screen((300, 100), width=32, height=32)
            for name, value in (("Addr", "0x20"), ("Data", "0xe0")):
                target = panel.signals[name]
                source = board.place("Constant", (180, target.location[1]), library="#Wiring",
                                     width=str(target.width), value=value)
                board.connect(source.out, target)
            board.connect(board.place("Clock", (180, 160), library="#Wiring").out, panel.signals["Clk"])
            board.connect(board.place("Button", (180, 140), library="#I/O").out, panel.signals["WE"])
            for y in (100, 300):
                chip = draft.main.place(board, (300, y))
                self.assertEqual(chip.ports, ())
            project.apply(draft)
            left, right = [part.inside for part in project.main.find("Board")]
            a, b = [part.peripherals.displays.one() for part in (left, right)]
            for engine in ("rust", "compatibility"):
                with project.simulate(engine=engine, drives={"a": left.one("Button"), "b": right.one("Button")},
                                      observe=a.signals) as run:
                    run.set(a=1)
                    run.tick()
                    self.assertEqual((run.vram(a)[32], run.vram(b)[32]), (0xe0, 0))
                    run.set(a=0, b=1)
                    run.tick()
                    self.assertEqual(run.vram(b)[32], 0)
                    run.tick()
                    self.assertEqual((run.vram(a)[32], run.vram(b)[32]), (0xe0, 0xe0))
                    run.reset()
                    self.assertFalse(any(run.vram(a)) or any(run.vram(b)))
