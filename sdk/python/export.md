# Export a project ZIP

[中文](zh/export.md)

Use `Project.export()` to share an editable circuit with its libraries and images. The ZIP includes applied edits, even before you save them. Open drafts stay out of the archive. Export leaves the source file alone and requires a new ZIP filename.

## Make a copy

Start with your own `board.circ` or create a sample with a live panel in an empty folder.

```sh
vibelogisim run --example peripherals board.circ
```

For a project with external libraries, check their origin before opening it with `Project.open("board.circ", trust_libraries=True)`. Third-party JARs can run code on your computer.

```python
from pathlib import Path
from vibelogisim import Project

with Project.open("board.circ") as project:
    receipt = project.export(Path("copy.zip"))
    print(receipt["entry"], receipt["bytes"])
    print(receipt["logisim"])
    print(receipt["verification"])
```

Extract the whole archive into a new directory. To keep editing in Vibe Logisim, open the file at `receipt["entry"]`. For this example, that is `project/board.circ`. Try a change, save, reopen and export again under a new name.

## Choose the file for Logisim-ITA

The Python SDK automatically tries to include a separate Logisim-ITA 2.16 copy for [interactive peripherals](peripherals.md). The desktop export dialog lets you choose a target and can produce a different archive layout. The paths below apply to `Project.export()`.

| `receipt["logisim"]` | What to open |
| --- | --- |
| `None` | No peripherals need conversion. Open `receipt["entry"]` if Logisim-ITA supports the components and libraries. |
| `status == "included"` | Keep the entire `logisim/` folder. Open `receipt["logisim"]["entry"]` in Logisim-ITA 2.16, here `logisim/board.circ`. |
| `status == "unavailable"` | Open the editable project in Vibe Logisim. Read `receipt["logisim"]["reason"]` to see why conversion failed. |

The wheel includes the Java library for live panels, pixel and text screens, buttons with key bindings or custom styling, and mouse inputs. For these devices in the main file or its subcircuits, the sender can normally export without Java or Node.js. The recipient should load only trusted libraries. Other third-party libraries still need support in the target environment.

### When conversion can fail

- A panel with `onChange` waits for a signal. The SDK skips the copy to preserve that timing. If live refresh suits your design, [change it in a separate file](peripherals.md#switch-a-panel-to-live-refresh) and test again.
- A legacy mouse can use subcircuit pins. To check the parent wiring with the wheel, use [JDK 17 or later and the matching Logisim-ITA 2.16 JAR](projects.md). Set `VIBE_LOGISIM_JAR` to the trusted JAR’s absolute path. If the parent drives those pins, it keeps control of the whole group. New mouse inputs use no subcircuit pins.
- Conversion covers devices in the same `.circ` file. A device in an external circuit library can prevent conversion.

## Try the controls in Logisim-ITA

1. Click the canvas with the hand tool before using the keyboard or mouse. To enter a running subcircuit, double-click its center in the parent with that tool. Only the open instance receives keyboard and mouse input.
2. Run the circuit and write to each video screen. Video memory starts empty. Check the pictures and icons on the target machine. Fonts, text widths and some drawing effects can vary.
3. Use Save As in the same directory. When moving the copy, take `libraries/` with it.

The two circuits are independent. Edit panels, key bindings and presentation settings in the Vibe Logisim project and export again. Keep the Logisim-ITA copy separate so it cannot overwrite your editable project.

## Check what you are sending

- The archive includes circuit definitions, components, toolbars, shortcuts and configured library tools. Referenced circuit libraries and JARs go into `project/libraries/` recursively. References become relative. Unused external libraries with no configuration are omitted.
- Button icons and panel images travel with the circuit, including frames that are currently hidden. Missing images, conflicting paths or changes to the source or libraries during export can stop it. Reopen and retest if a library changed.
- Other nearby documents, simulation history, desktop sessions and files loaded dynamically by external code stay outside the ZIP. Check circuit text, images and libraries for private information before sharing.

## Read the verification result

Before writing the ZIP, the SDK extracts it into an empty directory, checks each file, reopens each circuit and resolves library and image paths. Missing or inconsistent files block export.

If the system temporary directory is unavailable, the SDK creates a temporary folder beside the requested ZIP. Choose an output directory where you can create both files and folders.

At the root of the ZIP, `project-version.json` lists the SHA-256 of each file in `files`. The manifest excludes itself. `receipt["verification"]["files"]` counts those files. Hashes help detect changed files but cannot establish who sent them.

Both the manifest and the receipt give the original circuit revision in `sourceRevision` and the packaged main file's SHA-256 in `artifactSha256`. Rewriting library paths can change the digest. Run your checks on the extracted circuit.

| `receipt["verification"]["trial"]` | Startup check on the editable main circuit |
| --- | --- |
| `completed` | The built-in engine started and settled from the initial state. It also advanced two ticks if a clock was present. |
| `externalLibraries` | The SDK skipped the run because the main file refers to external libraries. Check their origin before loading them. |
| `unavailable` | The built-in engine could not finish the trial. Try the circuit in its target environment. |

The trial uses no live simulation state and executes no JARs. Check expected outputs with several inputs and test the display and controls in the recipient's application.
