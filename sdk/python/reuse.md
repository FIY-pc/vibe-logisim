# Reuse a subcircuit and change just one instance

[中文](zh/reuse.md)

A definition describes a circuit. Each placement of that definition has its own runtime state. You can share the design across two registers, then give one of them a different clock edge.

## Copy a definition into your project

Create a source file with the [reuse example](examples/reuse.py). This command tests both clock edges, saves the file and verifies it after reopening. Omit the filename to run in a temporary directory.

```sh
vibelogisim run --example reuse parts.circ
```

The file contains a `Lane` definition with a `Memory4` inside it. Import `Lane` into a new draft and place it twice. Both registers share a clock and have separate four-bit data paths.

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    lane = draft.import_circuit("parts.circ", "Lane")
    top = draft.main
    clock = top.input("Clock", (70, 50))
    for i, y in ((1, 100), (2, 180)):
        unit = top.place(lane, (300, y), label=f"R{i}")
        top.connect(top.input(f"D{i}", (70, y), width=4), unit["D"])
        top.connect(unit["Q"], top.output(f"Q{i}", (480, y), width=4))
        top.connect(clock, unit["Clock"])
    project.apply(draft)
    project.save("pair.circ")
```

`draft.import_circuit(path, circuit=None, *, name=None, rename=None)` returns the new local definition. Omit `circuit` to copy the source main circuit. You can also pass `draft.import_circuit(source.main, name="Lane")` from a saved, unchanged project. The SDK checks the source revision again.

- The copy includes referenced local definitions, positions, appearances, pin bindings, splitter mappings and untouched XML. Later changes to the source file do not update the copy.
- Resolve name collisions explicitly, for example `draft.import_circuit("parts.circ", "Lane", name="LaneB", rename={"Memory4": "CellB"})`. Internal references follow the new names. Overwrites, missing dependencies, cycles or accidental bindings to existing references leave the draft unchanged.
- Library IDs are remapped and missing built-ins can be added. Only required libraries are considered. External libraries stay linked. The target must already trust the same file and entry point. Definitions with dedicated peripheral bindings cannot be imported.
- The destination keeps its runtime version and options. The SDK compares interfaces, port positions, directions, widths and bit connections. Run your own sequences to check timing, especially across versions.

## Give R1 a falling edge

Editing `draft.circuit("Memory4")` would change every use. Start from `R1` in the main circuit, enter its instance and call `specialize` on the nested register. The check uses different data on each edge so a register sampling at the wrong time is easy to spot.

```python
from vibelogisim import Project

def check_pair(doc):
    with doc.simulate() as sim:
        sim.set(Clock=0, D1=3, D2=5)
        rising = sim.set(Clock=1)
        assert (rising.read("Q1"), rising.read("Q2")) == (0, 5)
        sim.set(D1=9, D2=12)
        falling = sim.set(Clock=0)
        assert (falling.read("Q1"), falling.read("Q2")) == (9, 5)

with Project.open("pair.circ") as project, project.edit() as draft:
    first = draft.main.one("Lane", label="R1")
    local = first.inside.one("Memory4").specialize("Falling")
    local.definition.one("Register").update(trigger="falling")
    check_pair(draft)
    project.apply(draft)
    project.save("edges.circ")

with Project.open("edges.circ") as reopened:
    check_pair(reopened)
```

`specialize` copies the selected definition and each ancestor on the path back to the starting circuit. It leaves side branches shared and checks pin mappings at every level. Failure leaves no partial copies. Use the returned placement to edit the new definition and select any old path objects again.

Your starting point determines the scope. Starting from `draft.circuit("Lane")` changes that definition for **every** instance of `Lane`. Start from `draft.main` to isolate one occurrence in the project.

## Start a separate project

To inherit the source version, simulation options or external libraries, use `Project.new_from_circuit`.

```python
from vibelogisim import Project

with Project.new_from_circuit("parts.circ", "Lane", name="Unit", main="Board") as p:
    with p.edit() as d:
        d.main.place(d.circuit("Unit"), (300, 100))
        p.apply(d)
    p.save("board.circ")
```

Omit `main` to make the selected definition the entry point. Giving `main` a name creates an empty parent. The new project has no path. On first save, choose a new filename. The SDK makes external references relative where possible, verifies their targets and carries the path adjustments through undo and redo.

External libraries may run Java code. Only use `trust_libraries=True` with `Project.new_from_circuit` or `Project.open` after verifying the source and its dependencies. Saving leaves library files in place. [Export the project](export.md) or preserve the libraries' relative paths when sharing it, then reopen at the destination.

## Manage definitions and libraries

| Task | How |
| --- | --- |
| Rename a definition | `stage = draft.rename_circuit("Cell", "Stage")` updates references and the main name if needed. Use the returned definition. Recreating the old name does not revive the old handle. |
| Change the entry point | `draft.set_main(stage)` |
| Delete a definition | `draft.delete_circuit("Unused")`. Switch the main circuit and remove all uses first. At least one definition must remain. |
| Enable a built-in library | `draft.add_library("#Memory")`. Placing `draft.main.place("RAM", (600, 100), library="#Memory", bus="separate")` adds the library if missing and leaves no declaration on failure. |

Rename, delete and set-main operations accept names or definitions from this draft. One `project.apply(draft)` creates one undo step.

To retain a dependency on a separate `.circ` library, save the file project first. With the [Java compatibility runtime](projects.md#when-you-need-java) and a trusted library, use `lib = draft.link_library("cells.circ", trust_libraries=True)` and pass `library=lib` to `place`. The path is relative to the project directory. Replacing the library after undo prevents redo. Use `import_circuit` for an independent copy.
