"""Edit hand-drawn project peripherals as circuit objects, then hand them off."""
import hashlib
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile
import zlib

from vibelogisim import Project, SDKError, ScreenPlacement


def picture(pixel):
    def chunk(tag, raw):
        return struct.pack(">I", len(raw)) + tag + raw + struct.pack(">I", zlib.crc32(tag + raw))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(bytes((0, *pixel)))) + chunk(b"IEND", b""))


def caption():
    return dict(id="label", kind="text", x="X", y="Y", content="B = {B}",
                size=16, color="#000000")


class Peripherals(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.destination = self.root / "board.circ"

    def test_triggered_panel_is_never_exported_as_a_live_screen(self):
        with Project.new() as project:
            with project.edit() as draft:
                draft.main.peripherals.display((220, 100), inputs={"Frame": 1},
                                               update={"onChange": "Frame"})
                project.apply(draft)
            project.save(self.destination)
            before = self.destination.read_bytes()
            receipt = project.export(self.root / "out.zip")
            self.assertEqual(receipt["logisim"]["status"], "unavailable")
            self.assertEqual(receipt["sourceRevision"], project.revision)
            self.assertEqual(self.destination.read_bytes(), before)
        with ZipFile(self.root / "out.zip") as package:
            self.assertEqual(package.read(receipt["entry"]), before)
            self.assertNotIn("logisim", {n.split("/")[0] for n in package.namelist()})
            self.assertIn(receipt["logisim"]["reason"], package.read("README.txt").decode())

    def exercise(self, project):
        devices = project.main.peripherals
        button = devices.buttons.one()
        screen = devices.displays.one()
        mouse = devices.mice.one()
        self.assertEqual(button.key, "Space")
        self.assertEqual(mouse.mapping["attachment"]["screenId"], screen.drawing["screenId"])
        self.assertEqual(list(screen.signals), ["B", "X", "Y"])
        self.assertEqual((mouse.buttons.width, mouse.valid.width), (5, 1))
        with project.simulate(drives={"B": button, "X": mouse.x, "Y": mouse.y},
                              observe=screen.signals) as run:
            run.set(B=1, X=28, Y=35)
            self.assertEqual([run.read(k) for k in ("B", "X", "Y")], [1, 28, 35])
            run.set(B=0, X=71, Y=62)
            self.assertEqual([run.read(k) for k in ("B", "X", "Y")], [0, 71, 62])

    def test_local_mouse_survives_reopening_without_adding_interface_pins(self):
        with Project.new() as project, project.edit() as draft:
            cell = draft.add_circuit("Pad")
            cell.peripherals.mouse((160, 120))
            for y in (100, 240):
                draft.main.place(cell, (300, y))
            project.apply(draft)
            project.save(self.destination)
        with Project.open(self.destination) as project:
            first, second = project.main.find("Pad")
            self.assertEqual(first.ports, ())
            left = first.inside.peripherals.mice.one()
            right = second.inside.peripherals.mice.one()
            signals = {"left": left.x, "right": right.x, "mask": left.buttons}
            for engine in ("rust", "compatibility"):
                with self.subTest(engine=engine), project.simulate(
                        drives=signals, observe=signals, engine=engine) as run:
                    run.set(left=75, mask=31)
                    self.assertEqual([run.read(k) for k in signals], [75, 0, 31])
                    run.set(right=201, mask=0)
                    self.assertEqual([run.read(k) for k in signals], [75, 201, 0])

    def test_from_blank_to_edit_and_return(self):
        with Project.new() as project, project.edit() as draft:
            sheet = draft.main
            devices = sheet.peripherals
            sheet.place("Button", (420, 240), library="#I/O")
            button = devices.button((180, 100), key="Space", label="Push")
            mouse = devices.mouse((180, 120))
            group = dict(id="group", kind="group", x=0, y=0, children=[caption()])
            screen = devices.display((350, 100), inputs={"B": 1, "X": 8, "Y": 8},
                                     layers=[group])
            mouse.attach(screen, region=(10, 10, 200, 80))
            sheet.connect(button.out, screen.signals["B"])
            sheet.connect(mouse.x, screen.signals["X"])
            sheet.connect(mouse.y, screen.signals["Y"])
            project.apply(draft)
            project.save(self.destination)
        with Project.open(self.destination) as project:
            self.exercise(project)
            original = project.revision
            with project.edit() as draft:
                devices = draft.main.peripherals
                devices.displays.one().update_layer("label", content="Active = {B}", angle="Y * 2")
                devices.mice.one().update(x=(255, 0, 8))
                devices.buttons.one().update(label="Test")
                project.apply(draft)
            project.undo()
            self.assertEqual(project.revision, original)
            project.redo()
            project.save()
        with Project.open(self.destination) as project:
            self.exercise(project)
            target = self.root / "board.zip"
            entry = project.export(target)["entry"]
        with ZipFile(target) as archive:
            archive.extractall(self.root / "returned")
        with Project.open(self.root / "returned" / entry) as project:
            self.exercise(project)
            devices = project.main.peripherals
            self.assertEqual(devices.buttons.one().label, "Test")
            self.assertEqual(devices.mice.one().axes, ((255, 0, 8), (0, 255, 8)))
            draw = devices.displays.one().drawing
            self.assertEqual(draw["layers"][0]["children"][0], dict(
                caption(), content="Active = {B}", angle="Y * 2"))

    def test_screen_uses_circuit_units_and_an_independent_long_edge(self):
        with Project.new() as project, project.edit() as draft:
            devices = draft.main.peripherals
            revision = draft.revision
            for bad in (
                dict(x=80, y=-40, width=340, height=200), [80, -40, 340, 200],
                dict(dx=80, dy=-40, width=340, height=200),
                dict(x=80, y=40, width=340, height=200), dict(x=80, y=40, w=340, h=200),
                dict(dx=80, dy=40, w=340, h=200), dict(offsetX=80, offsetY=-40, width=340, height=200),
                dict(x=0, y=-131071, extent=340), dict(x=0, y=0, extent=39),
                dict(x=0, y=0, extent=65536),
            ):
                with self.subTest(screen=bad), self.assertRaisesRegex(SDKError, 'screen.*x.*y.*extent.*longer side') as exc:
                    devices.display((250, 100), screen=bad)
                self.assertEqual(exc.exception.code, "DISPLAY")
                self.assertEqual(draft.revision, revision)
            placement = ScreenPlacement(x=90, y=-35, extent=340)
            display = devices.display((250, 100), size=(240, 320), screen=placement)
            self.assertEqual(display.drawing["screen"], placement)
            self.assertEqual(display.drawing["size"], [240, 320])
            self.assertEqual(len(devices.displays), 1)
            with display.edit() as drawing:
                drawing["screen"]["extent"] = 40
            with self.assertRaisesRegex(SDKError, "screen.*extent"):
                with display.edit() as drawing:
                    del drawing["screen"]["extent"]
            self.assertEqual(display.drawing["screen"]["extent"], 40)

    def test_invalid_updates_do_not_change_a_draft(self):
        with Project.new() as project, project.edit() as draft:
            devices = draft.main.peripherals
            button = devices.button((200, 50))
            mouse = devices.mouse((200, 120))
            display = devices.display((340, 110), inputs={"B": 1, "X": 8, "Y": 8},
                                      layers=[caption()])
            revision = draft.revision
            for method in (
                lambda: display.update_layer("label", x="Typo[1]"),
                lambda: display.update_layer("label", content="X = {X[8]}"),
                lambda: mouse.update(x=(1, 2, 6), y=(0, 500, 5)),
                lambda: mouse.attach(display, region=(300, 100, 100, 10)),
                lambda: button.update(icon="../private.png"),
                lambda: button.update(key="F12"),
                lambda: devices.mouse((220, 260), x=(-129, 1, 8)),
                lambda: devices.button((80, 350), radius=9),
                lambda: devices.display((480, 100), assets={"p": "/private.png"}),
            ):
                with self.assertRaises(SDKError):
                    method()
                self.assertEqual(draft.revision, revision)
            with self.assertRaises(SDKError):
                with display.edit() as data:
                    data["inputs"].reverse()
            self.assertEqual(draft.revision, revision)
            mouse.update(x=(-120, 100, 8), y=(-512, 511, 10))
            self.assertEqual(mouse.axes, ((-120, 100, 8), (-512, 511, 10)))
            self.assertEqual(mouse.y.width, 10)
            with patch("subprocess.run", side_effect=AssertionError("unexpected external validator")):
                display.update_layer("label", content="Update {X:02X}")
                self.assertEqual(display.drawing["layers"][0]["content"], "Update {X:02X}")
                button.update(label="Still usable")
                self.assertEqual(button.label, "Still usable")

    def test_only_referenced_assets_follow_save_undo_redo_and_export(self):
        raw = picture((220, 45, 34))
        original = self.root / "external.png"
        copy = self.root / "copy"
        copy.mkdir()
        raw_path = f"display-assets/{hashlib.sha256(raw).hexdigest()}.png"
        with Project.new() as project:
            with project.edit() as draft:
                devices = draft.main.peripherals
                original.write_bytes(b"bad")
                with self.assertRaises(SDKError):
                    devices.import_image(original)
                original.write_bytes(picture((1, 2, 3)))
                unused = devices.import_image(original)
                original.write_bytes(raw)
                path = devices.import_image(original)
                self.assertEqual(path, raw_path)
                original.unlink()
                devices.button((140, 100), label="Icon", icon=path)
                picture_layer = dict(id="tile", kind="image", x=50, y=50, width=40, height=40,
                                     source={"index": "Q", "frames": {"0": None, "1": "picture"}})
                devices.display((400, 100), assets={"picture": path}, layers=[picture_layer])
                project.apply(draft)
            project.undo()
            project.save(copy / "board.circ")
            self.assertFalse((copy / path).exists())
            project.redo()
            bundle = self.root / "unsaved.zip"
            project.export(bundle)
            with ZipFile(bundle) as archive:
                self.assertEqual(archive.read("project/" + path), raw)
                self.assertNotIn("project/" + unused, archive.namelist())
            self.assertFalse((copy / path).exists())
            (copy / path).parent.mkdir()
            (copy / path).write_bytes(b"do not overwrite")
            before = (copy / "board.circ").read_bytes()
            with self.assertRaises(SDKError):
                project.save()
            self.assertEqual((copy / path).read_bytes(), b"do not overwrite")
            self.assertEqual((copy / "board.circ").read_bytes(), before)
            (copy / path).unlink()
            project.save()
        self.assertEqual((copy / path).read_bytes(), raw)
        self.assertFalse((copy / unused).exists())
        with Project.open(copy / "board.circ") as project:
            self.assertEqual(project.main.peripherals.buttons.one().appearance["icon"], path)
            self.assertEqual(project.main.peripherals.displays.one().drawing["assets"]["picture"], path)
            (copy / path).unlink()
            with self.assertRaises(SDKError):
                project.export(self.root / "missing.zip")
            self.assertFalse((self.root / "missing.zip").exists())

    def test_generated_assets_cannot_silently_change_but_named_artwork_can(self):
        original = self.root / "editable.png"
        red, blue = picture((255, 0, 0)), picture((0, 0, 255))
        original.write_bytes(red)
        with Project.new() as project, project.edit() as draft:
            devices = draft.main.peripherals
            hashed = devices.import_image(original)
            devices.button((100, 100), icon=hashed)
            devices.button((100, 250), icon=original.name)
            project.apply(draft)
            project.save(self.destination)
        bundled = self.root / "shared.zip"
        original.write_bytes(blue)
        with Project.open(self.destination) as project:
            (self.root / hashed).write_bytes(blue)
            with self.assertRaisesRegex(SDKError, "图片内容已改变"):
                project.export(bundled)
            self.assertFalse(bundled.exists())
            (self.root / hashed).write_bytes(red)
            project.export(bundled)
        with ZipFile(bundled) as archive:
            self.assertEqual(archive.read("project/" + hashed), red)
            self.assertEqual(archive.read("project/" + original.name), blue)

    def test_a_damaged_unused_path_still_cannot_reveal_a_local_directory(self):
        with Project.new() as project, project.edit() as draft:
            draft.main.peripherals.display((200, 100), assets={"unused": "picture.png"})
            project.apply(draft)
            project.save(self.destination)
        valid = self.destination.read_bytes()
        self.assertIn(b"picture.png", valid)
        self.destination.write_bytes(valid.replace(b"picture.png", b"/private/picture.png"))
        with Project.open(self.destination) as project:
            with self.assertRaises(SDKError):
                project.export(self.root / "leak.zip")
            self.assertFalse((self.root / "leak.zip").exists())

    def test_a_later_missing_image_rolls_back_staged_output(self):
        original = self.root / "sample.png"
        original.write_bytes(picture((3, 4, 5)))
        with Project.new() as project, project.edit() as draft:
            kit = draft.main.peripherals
            path = kit.import_image(original)
            kit.button((150, 100), icon=path)
            kit.button((150, 200), icon="unavailable.png")
            project.apply(draft)
            with self.assertRaises(SDKError):
                project.save(self.destination)
            self.assertFalse(self.destination.exists())
            self.assertFalse((self.root / path).exists())
            self.assertFalse((self.root / "display-assets").exists())
            with project.edit() as repair:
                repair.main.peripherals.buttons[1].update(icon=None)
                project.apply(repair)
            project.save(self.destination)
            self.assertEqual((self.root / path).read_bytes(), original.read_bytes())
