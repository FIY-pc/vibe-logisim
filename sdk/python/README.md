# Vibe Logisim Python SDK

Build, check, diff, simulate, and export `.circ` digital logic circuits in Python 3.10+—no desktop app, Java, or Node.js required for standard circuits. Optionally connect to an open Vibe Logisim desktop window for live, undoable edits.

[中文](README.zh.md) · [GitHub](https://github.com/FIY-pc/vibe-logisim) · [API Reference](api.md)

## Install

```sh
pip install vibelogisim
```

## CLI Quick Start

```sh
vibelogisim run --example repair outputs.circ   # Build & test a sample circuit
vibelogisim check outputs.circ                  # Static DRC check (floating inputs, width mismatches, multi-driver)
vibelogisim inspect outputs.circ                # Inspect circuit structure and pins
vibelogisim diff a.circ b.circ                  # Diff two existing circuit files
```

> Using the portable desktop bundle? You can also run `./vibelogisim` (Linux) or `.\vibelogisim.cmd` (Windows) from the bundle directory. Building from source: [Source setup](projects.md#install-from-source).

## Quick Start

Save as `first.py` and run `python first.py`:

```python
from vibelogisim import Project, Sequence

with Project.new() as project, project.edit() as draft:
    main = draft.main
    a = main.input("A", (60, 100))
    y = main.output("Y", (280, 100))
    main.connect(a, y)

    plan = Sequence.from_steps(
        inputs={"A": 0},
        steps=[{"A": 1}],
        expected={"Y": {0: 0, 1: 1}},
    )
    report = plan.check(main)
    print(report.trace("Y"))  # (0, 1)

    if report.status == "passed":
        project.apply(draft)
        project.save("example.circ")
```

This prints `(0, 1)` and writes `example.circ`. If an assertion fails, the draft is discarded without touching disk.

## Standalone Scope

- **Zero extra dependencies (`pip install vibelogisim` only)**: standard circuit authoring, VRAM Display & Text VRAM, Custom Panel validation, static checks, diff, fast Rust simulation, and exporting standalone Logisim-ITA 2.16 packages.
- **Requires additional runtime**: third-party Java `.jar` libraries, uncommon legacy parts, legacy engine fallback, and original PNG rendering require JDK 17+ and a matching original Logisim JAR; live desktop sessions require Vibe Logisim Desktop.

## Guides

- **Authoring**: [Projects](projects.md#start-with-a-file) · [Wiring](construction.md) · [Diffs](changes.md) · [Components](components.md)
- **Simulation**: [Sequences](sequence.md) · [Events & RAM](events.md) · [Timing](timing.md) · [Evidence](evidence.md)
- **Peripherals & Export**: [Displays & VRAM](peripherals.md) · [Export for Logisim 2.16](export.md) · [Desktop Session](desktop.md)
- **Built-in CLI help**: `vibelogisim guide Simulation.read` / `vibelogisim guide sequence`
