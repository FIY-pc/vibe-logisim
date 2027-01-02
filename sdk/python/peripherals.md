# Buttons, mouse input and displays

[中文](zh/peripherals.md)

Use a **Custom Panel** to draw shapes, text and images from input signals. To write individual pixels or characters by address, choose a [video memory screen](#write-pixels-or-characters). The Python wheel can build, edit and test all three without the desktop, Java or Node.js. Existing designs with external libraries or unsupported components may need the [Logisim-ITA runtime](projects.md).

## Check when a panel refreshes

The pointer moved, but the dot stayed put. Read the wire with `sim.read("X")`, then check the last frame the panel accepted with `sim.received(screen)`.

The [peripherals example](examples/peripherals.py) wires a button and mouse to a panel that shows coordinates and a dot that changes color. It saves and reopens two designs, drives both with the same inputs, then checks the pins and accepted values for `Mark`, `X` and `Y`.

```sh
vibelogisim run --example peripherals
vibelogisim run --example peripherals pad.circ
vibelogisim run --example peripherals --on-change mark.circ
```

Each command tests both designs. The first keeps no files. The second keeps the live version and the third keeps the version triggered by `Mark`. Use new filenames. For the portable desktop bundle, run `./vibelogisim` or `.\vibelogisim.cmd` on Windows from the extracted folder.

All three inputs start at zero.

| Action | Mark | X at pin | X on live panel | X on Mark change |
| --- | ---: | ---: | ---: | ---: |
| Move | 0 | 100 | 100 | 0 |
| Press and move | 1 | 300 | 300 | 300 |
| Move while holding | 1 | 310 | 310 | 300 |
| Release in place | 0 | 310 | 310 | 310 |

In the third row both wires carry 310. The triggered panel still holds 300. It accepts 310 when `Mark` falls to zero, even though the pointer stays still.

Run this check on `mark.circ`. The `observe` argument gives each panel input a name for `read()`.

```python
from vibelogisim import Project

with Project.open("mark.circ") as project:
    devices = project.main.peripherals
    mouse = devices.mice.one()
    screen = devices.displays.one()
    drives = {"press": devices.buttons.one(), "left": mouse.x, "top": mouse.y}
    with project.simulate(drives=drives, observe=screen.signals) as sim:
        sim.set(press=1, left=300, top=71)
        sim.set(left=310)
        assert sim.read("X") == 310
        assert sim.received(screen) == {"Mark": "1", "X": "100101100", "Y": "01000111"}
```

Here `read()` returns an integer. The nine bits `100101100` in the accepted frame represent 300. A result of `None` from `received()` means there is no valid frame. A disconnected input has its own `None` value. An all-zero string means the panel received zero.

Read the frame before the next action. Ordinary samples retain the observed signals only. Identical frames cannot tell you how many times the panel refreshed. Check the rendered panel for layer expressions, colors and pixels. To inspect memory elsewhere in the circuit, see [Check RAM by instance and address](events.md#check-ram-by-instance-and-address).

## Switch a panel to live refresh

Use the `mark.circ` created above. Change the [refresh rule](api.md#displayedit), keep the inputs and layers, and save a new file.

```python
from vibelogisim import Project

with Project.open("mark.circ") as project, project.edit() as draft:
    with draft.main.peripherals.displays.one().edit() as drawing:
        drawing["update"] = "live"
    project.apply(draft)
    project.save("live.circ")
```

To check the saved copy, change `mark.circ` to `live.circ` in the previous test and replace `"100101100"` (300) with `"100110110"` (310) in the assertion. To restore the trigger, assign `{"onChange": "Mark"}` to `drawing["update"]`. Either transition of `Mark` triggers a refresh.

## Write pixels or characters

In a draft, use `io = draft.main.peripherals`. The position you give either screen is its `Addr` pin. Both screens take `Addr`, `Data`, `WE`, `Clk` and `Clr` in that order.

| Screen | Width × height in cells | Bits per cell |
| --- | --- | --- |
| `io.pixel_screen((300, 100))` | 32×32, **64×64**, 128×64, 128×96 | 1 monochrome, 4 VGA, **8 RGB332**, 16 RGB565 |
| `io.text_screen((300, 100))` | 32×16, **40×25**, 80×25 | **8 ASCII**, 16 ASCII with VGA colors |

Defaults are in bold. Pass `width`, `height` and `bits` to change them. Each instance has its own memory. Address zero is the top left, and the address of `(x, y)` is `y * width + x` with zero-based coordinates.

This example wires five input pins to a 16-bit text screen. With `Clr` low and `WE` high, a rising edge on `Clk` writes `0x1E41` at address 41. That cell is the second column of the second row. The low byte `0x41` encodes A. The high byte `0x1E` selects a blue background and yellow text.

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    screen = c.peripherals.text_screen((300, 100), bits=16)
    for name, pin in screen.signals.items():
        source = c.input(name, (100, pin.location[1]), width=pin.width)
        c.connect(source, pin)
    project.apply(draft)

    screen = project.main.peripherals.displays.one()
    with project.simulate(observe=screen.signals) as sim:
        sim.set(Addr=41, Data=0x1E41, WE=1, Clk=0, Clr=0)
        sim.set(Clk=1)
        assert sim.vram(screen)[41] == 0x1E41
        sim.set(WE=0, Clk=0, Data=0)
        sim.set(Clk=1)
        assert sim.read("Data") == 0
        assert sim.vram(screen)[41] == 0x1E41
        sim.set(Clr=1)
        assert sim.vram(screen)[41] == 0
```

With writes disabled, the data bus reads zero while the stored word stays `0x1E41`. Raising `Clr` clears the screen immediately. Reset also clears video memory. Use `sim.vram(screen)` for stored words and `sim.read("Data")` for the observed bus.

## Edit an existing circuit

Use `pad.circ` from the second command. The script changes the button label, reverses the Y axis and updates a text layer in one undoable edit.

```python
from vibelogisim import Project

with Project.open("pad.circ") as project:
    with project.edit() as draft:
        devices = draft.main.peripherals
        devices.buttons.one().update(label="Select")
        devices.mice.one().update(y=(179, 0, 8))
        screen = devices.displays.one()
        screen.update_layer("position", content="Position ({X}, {Y})")
        project.apply(draft)
    project.save("edited.circ")
    delivery = project.export("edited.zip")
    print(delivery["entry"])
    copy = delivery["logisim"]
    if copy and copy["status"] == "included":
        print(copy["entry"])
    elif copy:
        print(copy["reason"])
```

`circuit.peripherals` exposes `buttons`, `mice` and `displays` in a file project or draft. Use `.one()` for a unique match. With several devices, select by location or key. Only peripheral buttons carry custom styling and key bindings. `circuit.find("Button")` also finds ordinary buttons.

After `project.apply(draft)`, get fresh objects from the project. Saving before export is optional. The [export receipt](export.md) points to the editable project and, when available, a Logisim-ITA 2.16 copy. An `onChange` panel, a legacy mouse wired through subcircuit pins or a peripheral in an external library can prevent conversion. Keep the entire `logisim/` folder and load only trusted libraries.

## Wire a button, mouse and panel

Use `devices = draft.main.peripherals` in an edit.

- **Button.** `devices.button((220, 100), label="Mark", key="Space")` places the output at that point. Wire `button.out` and pass `button` itself in `drives`. Set `width`, `height`, `radius`, `color` or `icon`. Read `button.appearance` and remove a binding with `button.update(key=None)`.
- **Mouse.** `devices.mouse((220, 120), x=(0, 319, 9), y=(0, 179, 8))` places the X output there. Each axis takes a start, end and bit width. Reversed ranges and negative coordinates are valid. Wire `mouse.x`, `mouse.y`, `mouse.buttons` and `mouse.valid`. Each instance receives input independently without adding subcircuit pins.
- **Panel.** `devices.display((440, 100), size=(320, 180), inputs={"Mark": 1, "X": 9, "Y": 8})` places the first input there. The order of input names determines pin order. Wire or observe `screen.signals["X"]`. Refresh is live by default. Use `update={"onChange": "Mark"}` to refresh when a declared input changes.

Use `mouse.attach(screen)` for the whole display, or pass `region=(left, top, width, height)` in display pixels. Call `mouse.attach(None)` to restore the separate mouse pad.

### Position the display

`size` sets the pixel resolution. To position the panel on the circuit diagram, pass `screen={"x": 70, "y": -160, "extent": 680}` to `display()`. The SDK also exports the `ScreenPlacement` type.

All three values use circuit coordinates. The top-left offsets `x` and `y` from the first pin range from −131070 to 131070. The long side `extent` ranges from 40 to 65535. The short side follows the aspect ratio. Placement adjusts to keep terminals clear. Omit `screen` for automatic placement.

## Edit layers and import an image

Use a file project for full access to artwork and images. A [one-time desktop snapshot](desktop.md#use-a-one-time-connection) exposes only the permitted circuit data.

`screen.drawing` returns a copy of the current drawing definition. Use `screen.update_layer(id, ...)` for one layer, even inside a group. For several changes, use a single edit block. Keep input names, order and widths intact.

Put a static `marker.png` next to `pad.circ`. This example uses the same image as a button icon and as a pointer visible when `Mark` is high.

```python
from vibelogisim import Project

with Project.open("pad.circ") as project, project.edit() as draft:
    devices = draft.main.peripherals
    icon = devices.import_image("marker.png")
    devices.buttons.one().update(icon=icon)
    with devices.displays.one().edit() as drawing:
        drawing.setdefault("assets", {})["mark"] = icon
        drawing["layers"].append({
            "kind": "image", "id": "pointer", "source": "mark",
            "x": "X", "y": "Y", "width": 18, "height": 18,
            "visible": "Mark",
        })
    project.apply(draft)
    project.save("with-icon.circ")
```

On leaving the edit block, the SDK checks the [layer and expression rules](../../apps/workbench/src/display/studio/README.md) locally. It reports the offending layer for errors such as misspelled inputs, out-of-range bit slices or undeclared assets, leaving the previous drawing intact. Expressions run when the panel is drawn, so check the result on screen.

`import_image()` stages a static PNG, JPEG or WebP up to 16 MiB and returns a project-relative path. Identical content shares a file named by digest. If an imported file changes outside the SDK, restore it or import it again. Existing project images can use a path such as `assets/marker.png`. Avoid absolute paths, parent directories and symbolic links.

Saving or [exporting](export.md) includes only referenced images. Redo can restore a staged asset after undo. A file with the same name but different content blocks the write.
