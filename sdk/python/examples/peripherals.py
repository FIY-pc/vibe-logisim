"""Compare the same pointer movement on live and change-triggered displays."""
from pathlib import Path
from tempfile import TemporaryDirectory
import argparse

from vibelogisim import Component, Port, Project


def make(path, *, on_change=False):
    with Project.new() as project, project.edit() as draft:
        sheet = draft.main
        devices = sheet.peripherals
        button = devices.button((220, 100), label="标记", key="Space")
        mouse = devices.mouse((220, 120), x=(0, 319, 9), y=(0, 179, 8))
        screen = devices.display(
            (440, 100), inputs={"Mark": 1, "X": 9, "Y": 8},
            update={"onChange": "Mark"} if on_change else "live",
            layers=[
                dict(id="dot", kind="ellipse", x="X", y="Y", width=12, height=12,
                     fill={"when": "Mark", "yes": "#cb402d", "no": "#107764"}),
                dict(id="position", kind="text", x=12, y=20, anchor="left",
                     content="X {X}   Y {Y}", size=16, color="#253340"),
            ],
        )
        mouse.attach(screen)
        for source, name in [(button.out, "Mark"), (mouse.x, "X"), (mouse.y, "Y")]:
            sheet.connect(source, screen.signals[name])
        project.apply(draft)
        project.save(path)


def check(path, *, on_change=False):
    mode = "onChange" if on_change else "live"
    with Project.open(path) as project:
        devices = project.main.peripherals
        mouse = devices.mice.one()
        screen = devices.displays.one()
        drives: dict[str, Component | Port] = {"press": devices.buttons.one(), "left": mouse.x, "top": mouse.y}
        with project.simulate(drives=drives, observe=screen.signals) as sim:
            # Mark, input X, input Y, expected X and Y when only Mark triggers a refresh.
            for mark, x, y, held_x, held_y in [
                (0, 100, 55,   0,  0),
                (1, 300, 71, 300, 71),
                (1, 310, 71, 300, 71),  # Move with the button held.
                (0, 310, 71, 310, 71),  # Release without moving.
            ]:
                sim.set(press=mark, left=x, top=y)
                pins = tuple(sim.read(k) for k in ("Mark", "X", "Y"))
                if pins != (mark, x, y):
                    raise AssertionError(f"{mode} expected pins {(mark, x, y)}, got {pins}")

                saved = sim.received(screen)
                sx, sy = (held_x, held_y) if on_change else (x, y)
                expected = {"Mark": str(mark), "X": f"{sx:09b}", "Y": f"{sy:08b}"}
                received_x = saved.get("X") if saved else None
                if saved != expected or received_x is None:
                    raise AssertionError(f"{mode} at {pins} expected {expected}, got {saved}")
                print(f"{mode} Mark={mark} pin X={pins[1]} received X={int(received_x, 2)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path, nargs="?", help="Keep a new .circ file")
    parser.add_argument("--on-change", action="store_true",
                        help="Keep the change-triggered version instead of the live one")
    args = parser.parse_args()
    with TemporaryDirectory() as folder:
        for on_change in (False, True):
            output = Path(folder) / ("mark.circ" if on_change else "live.circ")
            if args.file and on_change == args.on_change:
                output = args.file
            make(output, on_change=on_change)
            check(output, on_change=on_change)
