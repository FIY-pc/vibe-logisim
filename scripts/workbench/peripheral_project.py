"""A live, six-bus peripheral board for both the SDK and stock ITA tests."""
from base64 import b64decode
from pathlib import Path
import sys
from zipfile import ZipFile

from vibelogisim import Project


def make():
    # Solid orange. The stock canvas test checks two independently painted assets.
    tile = Path("orange.png")
    tile.write_bytes(b64decode("iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAFUlEQVR4nGP8UiLynwENMKELUEEQAADkAoWUpAlqAAAAAElFTkSuQmCC"))
    with Project.new() as project:
        project.save("main.circ")
        with project.edit() as draft:
            parent = draft.add_circuit("other")
            sheet = draft.main
            devices = sheet.peripherals
            icon = devices.import_image(tile)
            opts = dict(width=120, height=60, radius=0.42, color="#4474ad")
            devices.button((220, 90), label="Mark", key="Space", icon=icon, **opts)
            devices.button((220, 330), label="Other", key="KeyA", **opts)
            mouse = devices.mouse((220, 160), x=(0, 319, 9), y=(0, 179, 8))
            panel = devices.display(
                (430, 90), inputs={"Mark": 1, "X": 9, "Y": 8, "Btns": 5, "Valid": 1, "Other": 1},
                assets={"tile": icon}, screen={"x": 90, "y": -10, "extent": 480},
                layers=[
                    dict(id="back", kind="rect", x=160, y=90, width=320, height=180, fill="#ebf3fc"),
                    dict(id="band", kind="rect", x=160, y=12, width=320, height=24, fill="#22384d"),
                    dict(id="caption", kind="text", x=8, y=12, size=12, color="#ffffff", anchor="left",
                         content="X {X:03d} Y {Y:03d}   Keys {Btns:05b}   Valid {Valid}"),
                    dict(id="mark", kind="ellipse", x="X", y="Y", width=18, height=18, visible="Valid",
                         fill={"when": "Mark", "yes": "#cb402d", "no": "#107764"}),
                    dict(id="chip", kind="rect", x=47, y=162, width=74, height=23, radius=5, content="MARK",
                         fill={"when": "Mark", "yes": "#cb402d", "no": "#107764"}),
                    dict(id="other", kind="rect", x=145, y=162, width=74, height=23, radius=5, content="A",
                         fill={"when": "Other", "yes": "#cb402d", "no": "#107764"}),
                    dict(id="bitmap", kind="image", x=298, y=160, width=18, height=18, source="tile"),
                ])
            mouse.attach(panel)
            for i, y in enumerate((90, 160, 190, 220, 250, 330)):
                x, dest = 260 + i * 10, 90 + i * 20
                if y == dest:
                    sheet.wire((220, y), (430, y))
                else:
                    sheet.wire((220, y), (x, y), (x, dest), (430, dest))
            # The same controls also run as two instances. No parent wires
            # should be needed for the four mouse inputs in either orientation.
            parent.place(sheet, (100, 100))
            parent.place(sheet, (300, 100), facing="north")
            project.apply(draft)
        project.save()
        return project.export("delivery.zip")


if __name__ == "__main__":
    receipt = make()
    copy = receipt.get("logisim", {})
    assert copy.get("status") == "included" and copy.get("entry") == "logisim/main.circ", receipt
    if len(sys.argv) > 1:
        # Transfer only the standalone files, never the editable project or its assets.
        with ZipFile("delivery.zip") as package:
            assert package.getinfo("project/main.circ").file_size > 0
            for name in (copy["entry"], "logisim/libraries/vibe-peripherals.jar"):
                package.extract(name, sys.argv[1])
    print(receipt)
