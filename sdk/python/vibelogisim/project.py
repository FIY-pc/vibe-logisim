"""File ownership, trial edits and snapshot-bound runs."""
from __future__ import annotations

import base64
import os
from collections import Counter
from collections.abc import Mapping
from hashlib import sha256
from os import PathLike
from pathlib import Path
from typing import TYPE_CHECKING, Literal, TypeVar

from ._check import CheckReport, check as _check
from ._transport import Pipe
from .circuit import Circuit, Component, Port
from .errors import SDKError
from .evidence import Source, _implicit_probe
from .simulation import Simulation
from .vectors import Row

if TYPE_CHECKING:
    from .live import AttachedProject

_Doc = TypeVar("_Doc", bound="_Document")


def _matches_focus(actual, requested, circuit):
    """An older renderer may silently ignore a new option and send an unmarked sheet."""
    if (not isinstance(actual, dict) or actual.get("circuit") != circuit
            or actual.get("root") != requested["root"] or actual.get("instance") != requested["instance"]):
        return False
    items = actual.get("items")
    if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
        return False
    # Returned items also describe the visible geometry of each target.
    fields = ("kind", "id", "port", "mark")
    return [{k: item[k] for k in fields if k in item} for item in items] == requested["items"]


def _identities(rows, previous, keys):
    """Carry identities only through the draft's non-moving edits.

    IDs come from anchors. Stacks can be renumbered on any edit. Deletion
    drops a key immediately, even if the next edit restores the same bytes.
    """

    def anchor(row):
        return row["location"]["x"], row["location"]["y"]

    old = Counter(map(anchor, previous.values()))
    new = Counter(map(anchor, rows.values()))
    result = {}
    for key, row in rows.items():
        part = previous.get(key)
        if (part and old[anchor(row)] == new[anchor(row)] == 1
                and part["location"] == row["location"]
                and part["name"] == row["name"] and part["library"] == row["library"]):
            # A port also needs an unchanged configuration.
            identity, config = keys[key]
            result[key] = (identity, config if part == row else object())
        else:
            result[key] = (object(), object())
    return result


class _Document:
    def _ensure_open(self):
        if self._closed or (isinstance(self, Draft) and self._parent._closed):
            raise SDKError("The project or draft is closed.", code="CLOSED")

    def _origin(self, row):
        # A paired workbench shares the origin category, never the library path.
        lib = row["library"]
        if lib is None:
            return "local" if row["name"] in self._sheets else "unknown"
        if self._descriptors is None:
            return lib
        desc = self._descriptors.get(lib)
        if desc is None:
            return "unknown"
        return "builtIn" if desc.startswith("#") else "library"

    def _replace(self, view, *, continuing=False):
        previous = self._rows if continuing else {}
        keys = self._keys if continuing else {}
        self._view = view
        # The backend reports the verified library binding on first open.
        if "dependencies" in view:
            self._dependencies = view["dependencies"]
        elif not hasattr(self, "_dependencies"):
            raise SDKError("The service omitted external library versions. Check your SDK version.", code="PROTOCOL")
        self._version = object()
        self._sheets = {c["name"]: c for c in view["circuits"]}
        previous_ids = getattr(self, "_sheet_ids", {})
        self._sheet_ids = {name: previous_ids.get(name, object()) for name in self._sheets}
        self._descriptors = self.libraries if "libraries" in view else None
        self._rows = {name: {part["id"]: part for part in sheet["components"]}
                      for name, sheet in self._sheets.items()}
        self._keys = {name: _identities(rows, previous.get(name, {}), keys.get(name, {}))
                      for name, rows in self._rows.items()}
        # A parent instance's own row does not describe its child pins.
        if not continuing:
            self._symbol_versions = {}
        self._interfaces = {
            name: (self._symbol_versions.get(name),) + tuple(self._keys[name][key][1] for key, row in rows.items()
                        if row["name"] == "Pin" and self._origin(row) == "builtIn")
            for name, rows in self._rows.items()
        }
        self._observations = {}
        self._measured = set()
        self._ports = {}
        self._uncertain = {}
        self._conflicts = {}
        if not continuing:
            self._placed = {}

    def _request(self, op, **args):
        self._ensure_open()
        return self._pipe.request(op, revision=self.revision, draft=self._draft, **args)

    def _change(self, op, **args):
        if self._draft is None:
            raise SDKError("Make edits in the draft returned by project.edit().", code="READ_ONLY")
        change = self._request(op, **args)
        if change["base"] != self.revision or change["id"] != self._view["id"]:
            raise SDKError("The draft changes do not match the current document.", code="STALE_REVISION")
        if change["revision"] == self.revision:
            return
        # Apply the document's ordered change. A reused prefix is an encoding
        # of identical rows, never proof that an object or a net survived.
        sheets = self._sheets.copy()
        for sheet in change["circuits"]:
            old = sheets.get(sheet["name"], {})
            for field in ("components", "wires"):
                keep = sheet["keep"][field]
                rows = old.get(field, ())
                if not 0 <= keep <= len(rows):
                    raise SDKError("The service returned an incomplete draft.", code="PROTOCOL")
                sheet[field] = [*rows[:keep], *sheet[field]]
            del sheet["keep"]
            sheets[sheet["name"]] = sheet
        change["circuits"] = [sheets[name] for name in change.pop("order")]
        placed = change.pop("placed", [])
        before = self._keys
        if op == "setSymbol":
            self._symbol_versions[args["circuit"]] = object()
        self._replace(change, continuing=True)
        # Placing a neighbour or drawing a wire leaves existing terminals
        # on this sheet intact. Drop stacked/renumbered components and every
        # other sheet: a pin placed here can change a parent's interface.
        # Network queries still request an observation at this exact revision.
        if op == "edit" and args["edit"]["kind"] in ("place", "wire"):
            sheet = args["circuit"]
            self._placed = {
                (name, key): ends for (name, key), ends in self._placed.items()
                if name == sheet and key in self._keys[name]
                and before[name][key] == self._keys[name][key]
            }
        elif op != "route":
            self._placed = {}
        for part in placed:
            self._placed[args["circuit"], part["componentId"]] = part["ends"]
        return change.get("imported")

    def _cache(self, data):
        name = data["circuit"]
        self._observations[name] = data
        self._uncertain[name] = frozenset(data.get("uncertainNets", ()))
        self._conflicts[name] = {
            (p["location"]["x"], p["location"]["y"])
            for conflict in data["widthIncompatibilities"] for p in conflict["points"]
        }
        self._ports[name] = {c["componentId"]: c["ends"] for c in data["components"]}

    def _focus(self, name, *, geometry=False):
        # Measured geometry includes the connections. A port-only observation
        # cannot supply the real bounds of text or a label.
        if name not in self._observations or geometry and name not in self._measured:
            mode = "layout" if geometry else "electrical"
            self._cache(self._request("observe", circuit=name, mode=mode))
            if geometry:
                self._measured.add(name)
        return self._observations[name]

    def _ends(self, name, id, *, networks=False):
        if not networks and name not in self._ports and (name, id) in self._placed:
            return self._placed[name, id]
        self._focus(name)
        if id not in self._ports[name]:
            raise SDKError(f"The runtime could not locate {name}/{id}.", code="NOT_FOUND")
        return self._ports[name][id]

    def __enter__(self: _Doc) -> _Doc:
        return self

    def __exit__(self, *_):
        self.close()

    @property
    def origin(self) -> str:
        """Where this snapshot came from. A draft never identifies the published version."""
        if self._draft is not None:
            return "draft"
        return "memory" if self.dirty or self.path is None else "file"

    @property
    def document(self) -> str:
        """Evidence scope. Equal contents at two paths do not identify one document."""
        if "document" in self._view:
            return self._view["document"]
        if self._draft is not None:
            return "draft:" + sha256(self._draft.encode()).hexdigest()
        if self.path is None:
            return "untitled:" + self._view["id"]
        # Project.open canonicalizes its path. Do not put local paths in a report.
        return "file:" + sha256(os.fsencode(os.path.normcase(self.path))).hexdigest()

    @property
    def libraries(self) -> dict[str, str]:
        """Library descriptors recorded in this design, keyed by local library id."""
        if "libraries" not in self._view:
            raise SDKError("Desktop snapshots do not expose library paths.", code="READ_ONLY")
        return {item["id"]: item["descriptor"] for item in self._view["libraries"]}

    @property
    def dependencies(self) -> str:
        """Fingerprint of the resolved libraries. Compare it alongside document and
        revision when reusing observations.
        """
        return self._dependencies

    @property
    def revision(self) -> str:
        """Design version used to bind edits and runs. Inputs and clock ticks leave it
        unchanged.
        """
        return self._view["revision"]

    @property
    def dirty(self) -> bool:
        """Whether the current design has unsaved changes. An applied edit may still need
        saving.
        """
        return self._view["dirty"]

    @property
    def path(self) -> Path | None:
        """Current file path, or None for an untitled design or a view without a shared
        path.
        """
        value = self._view["path"]
        return Path(value) if value else None

    @property
    def main(self) -> Circuit:
        """Entry circuit definition. Use circuit(name) for another definition or
        Component.inside to follow a specific instance.
        """
        return self.circuit(self._view["main"])

    @property
    def circuits(self) -> tuple[Circuit, ...]:
        """All local definitions, including main. A definition can have multiple instances."""
        return tuple(self.circuit(name) for name in self._sheets)

    def circuit(self, name: str) -> Circuit:
        """Look up a shared local definition by exact name. Missing definitions raise
        NOT_FOUND.
        """
        self._ensure_open()
        return Circuit(self, name)

    def _picture(self, path, circuit, row, *, focus=None):
        if isinstance(circuit, Circuit):
            if circuit._owner is not self or circuit._path:
                raise SDKError("Select a circuit definition in the current project.", code="REFERENCE")
            circuit._check()
            circuit = circuit.name
        trial = None
        if row is not None:
            from .vectors import Row
            if not isinstance(row, Row) or row.sample is None or row.sample.source is None:
                raise ValueError("Use a measured row returned by Vectors.check().")
            src = row.sample.source
            if (src.document, src.revision, src.dependencies) != (
                    self.document, self.revision, self.dependencies):
                raise SDKError("The reading belongs to another circuit or revision.", code="STALE_REVISION")
            if circuit is not None and circuit != src.circuit:
                raise ValueError("The selected circuit does not match the reading.")
            circuit = src.circuit
            trial = dict(inputs=list(row.inputs.items()),
                         outputs=[(k, row.sample.read(k)) for k in row.expected])
        # An older desktop ignores the draft field on a live picture request.
        op = "picture"
        if self._draft is not None:
            op = "draftPicture"
            if circuit is None:
                circuit = self.main.name
        options = {"trial": trial} if focus is None else {"focus": focus}
        result = self._request(op, circuit=circuit, **options)
        if result.get("revision") != self.revision or (
                circuit is not None and result.get("circuit") != circuit):
            raise SDKError("The preview does not match the current revision or circuit.", code="STALE_REVISION")
        if focus is not None and not _matches_focus(result.get("focus"), focus, circuit):
            raise SDKError("The rendering is missing the requested marks. Check the workbench and SDK versions.",
                           code="PROTOCOL")
        data = base64.b64decode(result.pop("png"), validate=True)
        with Path(path).open("xb") as f:
            f.write(data)
        return result

    def simulate(
        self, circuit: Circuit | str | None = None, *, drives: Mapping[str, Component | Port] | None = None,
        observe: Mapping[str, Component | Port] | None = None, initial: Mapping[str, int] | None = None,
        engine: Literal["auto", "rust", "compatibility"] = "auto",
    ) -> Simulation:
        """Start a private run at power-on on this revision, using the main definition by
        default. The desktop clock and live inputs stay unchanged. Use
        AttachedProject.sample() for a live frame.

        Bind drives to root input pins, buttons or local mouse outputs. By default,
        labelled input pins and named buttons are bound. Map observation aliases
        to pins, buttons or individual ports with observe. By default, labelled
        output pins are observed. Pass {} to disable either automatic binding.
        Use Component.inside to select nested buttons or probes. The initial
        mapping sets bound root pins before propagation. Buttons require set().

        Use Simulation.set() or tick() to advance, then read() or bits() for wires. For
        stored values call memory(), registers(), matrix() or received() on the run
        before advancing again. For example, observe=display.signals can change while
        received(display) still holds an earlier frame.
        """
        if circuit is None:
            circuit = self.main
        elif isinstance(circuit, str):
            circuit = self.circuit(circuit)
        if circuit._owner is not self or circuit._path:
            raise SDKError("Start the simulation from a circuit definition in this project.", code="REFERENCE")
        if drives is None or observe is None:
            inputs, outputs = {}, {}
            for part in circuit.components:
                if part.origin != "builtIn":
                    continue
                if part.kind == "Pin" and part.label:
                    incoming = part.attributes.get("output", "false") != "true"
                    group = inputs if incoming else outputs
                    label = part.label
                elif part.kind == "Button" and (part.key or part.label):
                    group, label = inputs, part.key or part.label
                else:
                    continue
                if (group is inputs and drives is not None) or (group is outputs and observe is not None):
                    continue
                if label in group:
                    raise SDKError(f"Duplicate name {label}. Specify the binding explicitly.", code="AMBIGUOUS")
                group[label] = part
            drives = inputs if drives is None else drives
            observe = outputs if observe is None else observe
        ins, outs = {}, {}
        for alias, part in drives.items():
            port = part if isinstance(part, Port) else None
            if port is not None:
                port._check()
                part = port.component
            if not isinstance(part, Component) or not isinstance(alias, str):
                raise TypeError("Provide a name and a component for each input.")
            part._check()
            # The engine validates the complete bank in this exact file and instance.
            mouse = part.kind == "Constant" and "vibeMouse" in part.attributes
            if port is not None and (port.index != 0 or port.direction != "output"
                                     or part.origin != "builtIn" or not (part.kind == "Pin" or mouse)):
                raise SDKError("Use the output port of an input pin or a mouse input.", code="REFERENCE")
            if part.circuit._path:
                if (part.circuit._owner is not self or part.circuit._root != circuit.name
                        or not (part.kind == "Button" or mouse) or part.origin != "builtIn"):
                    raise SDKError(
                        "In a subcircuit, drive only buttons or mouse inputs selected from the simulation root.",
                        code="REFERENCE")
                ins[alias] = (*part.circuit._path, part.id)
            else:
                circuit._require(part)
                ins[alias] = part.id
        for alias, port in observe.items():
            if isinstance(port, Component):
                if not _implicit_probe(port):
                    raise TypeError("Select a specific port on the component to observe.")
                port._check()
                address = {"component": port.id, "port": 0}
            elif isinstance(port, Port):
                address = port._address()
            else:
                raise TypeError("Select a port, button or pin to observe.")
            if not isinstance(alias, str):
                raise TypeError("Signal names must be strings.")
            local = port.circuit
            if local._owner is not self or local._root != circuit.name:
                raise SDKError("Follow the instance path from the simulation root to select the port to observe.",
                               code="REFERENCE")
            outs[alias] = dict(address, path=local._path)
        startup = Simulation._inputs(initial, {})
        if not startup.keys() <= ins.keys():
            raise SDKError("Set initial values only for bound input pins.", code="REFERENCE")
        frame = self._request("start", circuit=circuit.name, engine=engine, drives=ins, observe=outs,
                              **({"initial": startup} if startup else {}))
        source = Source._start(self, circuit.name, ins, outs, frame, initial=startup)
        return Simulation(self._pipe, frame, source)


class _Drawing(_Document):
    """Structure-only view from Project.inspect(). Inspect components, attributes and wires
    without resolving libraries. Operations requiring the runtime raise STRUCTURE_ONLY.
    """

    _draft = None
    _closed = False

    def __init__(self, path):
        pipe = Pipe()
        try:
            self._replace(pipe.request("inspect", path=str(Path(path).resolve())))
        finally:
            pipe.close()

    def _request(self, op, **args):
        raise SDKError(
            "Only the circuit structure is loaded. "
            "Check dependencies and use Project.open() to trace wiring or simulate.",
            code="STRUCTURE_ONLY")

    def close(self) -> None:
        """Release this drawing and invalidate its circuit handles."""
        self._closed = True


class _EditableProject(_Document):
    """A branch with its own edits and experiments, on disk or in a workbench."""

    _draft = None

    def close(self) -> None:
        """Release this branch and its experiments. Closing never applies drafts or saves a
        file.
        """
        if not self._closed:
            self._closed = True
            self._pipe.close()

    def edit(self) -> Draft:
        """Create a private draft of this version. Edit draft.main or draft.circuit(name),
        then call apply(draft) inside the with block to keep changes. Otherwise exit
        discards them.
        """
        return Draft(self, self._request("fork"))

    def apply(self, draft: Draft, *, title: str = "修改电路") -> dict | None:
        """Accept a draft from this branch as one undoable edit. A successful apply closes
        the draft. Select components again from the updated project. Stale drafts
        require a fresh edit.

        A file Project returns None and needs save() to write to disk. An
        AttachedProject updates the desktop and returns a receipt. Check saved and dirty
        separately. Pass its optional change to Client.change() to look back later.
        If detached is true, the receipt stands and you must reconnect
        before further work.
        """
        if not isinstance(draft, Draft) or draft._parent is not self:
            raise SDKError("This draft belongs to another project.", code="REFERENCE")
        result = draft._request("apply", title=title)
        draft._closed = True
        return self._accept(result)

    def source(self) -> str:
        """Get the current branch's original .circ text, including unsaved edits."""
        return self._request("source")


class Project(_EditableProject):
    """A standalone circuit file or untitled design. Start with Project.open() or
    Project.new() in a with block. Inspect main, try an edit(), apply() the draft and
    save() explicitly. For unsaved work in an open window use Client.attach().
    """

    def check(self, *, circuit: str | None = None) -> CheckReport:
        """Check wiring in every local definition, or only the named definition.
        Reads the current revision without simulation, Java or external code.
        Review report.errors before simulating and report.warnings for shared buses.

        From the terminal, use `vibelogisim check DESIGN.circ [--json]`.
        Exit codes are 0 for no errors, 1 for errors or incomplete analysis
        and 2 for invalid arguments or an unreadable project. Supplying a
        CASES.json file runs the functional tests instead.
        """
        return _check(self, circuit)

    @staticmethod
    def inspect(path: str | PathLike[str]) -> _Drawing:
        """Read stored components and wires without loading external libraries. Use open()
        after checking dependencies to trace nets or simulate.
        """
        return _Drawing(path)

    def __init__(self, op, **params):
        self._closed = False
        reuse = op in ("open", "new", "newFromCircuit") and not params.get("trustLibraries")
        self._pipe = Pipe(reuse=reuse)
        try:
            self._replace(self._pipe.request(op, **params))
        except BaseException:
            self._closed = True
            self._pipe.close(discard=True)
            raise

    @staticmethod
    def windows() -> list[dict]:
        """List only desktop workspaces enabled by the user."""
        from .live import windows
        return windows()

    @staticmethod
    def reference(text: str, *, image: str | PathLike[str] | None = None) -> dict:
        """Read a copied selection or change reference. For kind='change' use Client.change()."""
        from .live import reference
        return reference(text, image=image)

    @staticmethod
    def attach(
        path: str | PathLike[str] | None = None, *, window: str | None = None,
        reference: str | dict | None = None, change: dict | None = None,
    ) -> AttachedProject:
        """Attach to an enabled desktop document including unsaved edits. Select by path or
        window, a copied canvas reference, or a Client.change() result for the current
        revision. Use Client.attach() when you also need location() or show().
        """
        from .live import AttachedProject
        return AttachedProject(path, window, reference, change)

    @classmethod
    def open(cls, path: str | PathLike[str], *, trust_libraries: bool = False) -> Project:
        """Open a .circ file from disk for independent editing and simulation. Use
        inspect() for untrusted drawings. Enable trust_libraries only after verifying
        dependencies because external libraries can execute code.
        """
        return cls("open", path=str(Path(path).resolve()), trustLibraries=trust_libraries)

    @classmethod
    def new_from_circuit(
        cls, path: str | PathLike[str], circuit: str | None = None, *, name: str | None = None,
        main: str | None = None, trust_libraries: bool = False,
    ) -> Project:
        """Copy one definition and its dependencies into an untitled project.

        Omit circuit to copy the source main. Use name to rename the copy and
        main to add an empty parent definition. Check external libraries before
        enabling trust_libraries. Save the result to a new path.
        """
        return cls("newFromCircuit", path=str(Path(path).resolve()), circuit=circuit,
                   name=name, main=main, trustLibraries=trust_libraries)

    @classmethod
    def new(cls) -> Project:
        """Start an untitled project with an empty main definition. Give the first save() a
        new path.
        """
        return cls("new")

    def _accept(self, result):
        self._replace(result)

    def undo(self) -> None:
        """Revert one applied edit in memory. Reacquire handles before making further
        changes.
        """
        self._replace(self._request("undo"))

    def redo(self) -> None:
        """Reapply one undone edit in memory, checking that its dependencies are still
        available.
        """
        self._replace(self._request("redo"))

    def render(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, scale: int = 2,
    ) -> dict:
        """Draw a definition in its current revision to a new PNG or SVG file with Rust.

        Choose the format by file extension. Scale is an integer from 1 to 4.
        Returns dimensions, circuit, revision, format and notes. No Java or GUI
        is used. For a live view of a Rust experiment, use Simulation.render().
        """
        from ._render import schematic
        return schematic(self, path, circuit, scale)

    def picture(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None,
    ) -> dict:
        """Write a new PNG and return render metadata. A measured Vectors row must match
        this version and reproduce its outputs. The project file stays unchanged.
        """
        if circuit is None and row is None:
            circuit = self.main.name
        return self._picture(path, circuit, row)

    def export(self, path: str | PathLike[str]) -> dict:
        """Write the current design, libraries and referenced assets to a new ZIP without
        requiring save(). The receipt's entry identifies the circuit to open after
        extraction. For interactive components, logisim reports a separate ITA 2.16
        copy and its entry or explains why only the editable project was included.
        It is None for a design without those components.
        """
        return self._request("export", path=str(Path(path).absolute()))

    def save(self, path: str | PathLike[str] | None = None) -> None:
        """Write the applied design in place, or choose a new sibling file and switch to
        it. An untitled project requires a path. Existing unrelated files and changed
        dependencies block saving. Use export() to package dependencies.
        """
        target = str(Path(path).absolute()) if path is not None else None
        self._replace(self._request("save", path=target))


class Draft(_Document):
    """A private editable revision from project.edit(). Inspect and simulate it before
    applying. Exiting the with block discards unapplied changes.
    """

    def __init__(self, project, result):
        self._parent = project
        self._dependencies = project.dependencies
        self._pipe = project._pipe
        self._closed = False
        self._draft = result["id"]
        self._replace(result["view"])

    def check(self, *, circuit: str | None = None) -> CheckReport:
        """Run Project.check on the private draft without applying or saving it."""
        return _check(self, circuit)

    def source(self) -> str:
        """Read the current draft as .circ text without publishing the edit."""
        return self._request("draftSource")

    def render(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, scale: int = 2,
    ) -> dict:
        """Draw a definition in its current revision to a new PNG or SVG file with Rust.

        Choose the format by file extension. Scale is an integer from 1 to 4.
        Returns dimensions, circuit, revision, format and notes. No Java or GUI
        is used. For a live view of a Rust experiment, use Simulation.render().
        """
        from ._render import schematic
        return schematic(self, path, circuit, scale)

    def picture(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None,
    ) -> dict:
        """Preview a draft definition in a new PNG without applying or saving it.

        Defaults to the main circuit, or the circuit measured by a Vectors row.
        """
        return self._picture(path, circuit, row)

    def import_circuit(
        self, path: str | PathLike[str] | Circuit, circuit: str | None = None, *, name: str | None = None,
        rename: Mapping[str, str] | None = None,
    ) -> Circuit:
        """Copy a saved definition and its local dependencies into this draft. Pass a file
        path or an unchanged, saved Circuit. Use name for the imported definition and
        rename for dependencies.
        """
        from ._reuse import import_circuit
        return import_circuit(self, path, circuit, name=name, rename=rename)

    def add_circuit(self, name: str) -> Circuit:
        """Create an empty native definition in this draft."""
        if not isinstance(name, str) or not name.strip() or name.strip() != name or not name.isprintable():
            raise SDKError(
                "Circuit names cannot be empty or contain leading or trailing spaces or control characters.",
                code="INVALID_REQUEST")
        if any(part.library is None and part.kind == name
               for circuit in self.circuits for part in circuit.components):
            raise SDKError("This circuit name is already referenced.", code="REFERENCE")
        self.main._edit(kind="addCircuit", name=name)
        return self.circuit(name)

    def _definition(self, circuit):
        if isinstance(circuit, str):
            return self.circuit(circuit)
        if not isinstance(circuit, Circuit) or circuit._owner is not self or circuit._path:
            raise SDKError("Select a circuit definition from the same draft.", code="REFERENCE")
        circuit._check()
        return circuit

    def rename_circuit(self, circuit: str | Circuit, name: str) -> Circuit:
        """Rename a definition and its uses. Return the new handle."""
        if not isinstance(name, str) or not name.strip() or name.strip() != name or not name.isprintable():
            raise SDKError("Provide a valid circuit name.", code="INVALID_REQUEST")
        self._definition(circuit)._edit(kind="renameCircuit", name=name)
        return self.circuit(name)

    def delete_circuit(self, circuit: str | Circuit) -> None:
        """Remove an unused definition. Switch main and remove dependent instances first."""
        self._definition(circuit)._edit(kind="deleteCircuit")

    def set_main(self, circuit: str | Circuit) -> None:
        """Make a local definition the project entry point for opening and default
        simulations.
        """
        self._definition(circuit)._edit(kind="setMain")

    def add_library(self, descriptor: str) -> str:
        """Enable an optional builtin. Ordinary placement does this automatically."""
        self.main._edit(kind="addLibrary", library=descriptor)
        return descriptor

    def add_jar_library(
        self, path: str | PathLike[str], class_name: str | None = None, *, trust_library: bool = False,
    ) -> str:
        """Load a trusted Logisim JAR in a saved standalone project. This can execute
        Java code. Supply class_name if the manifest lacks Library-Class. Pass the
        returned descriptor to Circuit.place() to use a component.
        """
        before = set(self.libraries.values())
        self.main._edit(kind="addJarLibrary", path=os.fspath(path),
                        trustLibrary=trust_library, **{"class": class_name})
        return next(desc for desc in self.libraries.values() if desc not in before)

    def link_library(self, path: str | PathLike[str], *, trust_libraries: bool = False) -> str:
        """Link a verified .circ library relative to a saved standalone project.

        Pass trust_libraries=True only for trusted dependencies. Use the returned
        descriptor with Circuit.place(). Use import_circuit() to copy a definition.
        """
        before = set(self.libraries.values())
        self.main._edit(kind="addCircuitLibrary", path=os.fspath(path),
                        trustLibraries=trust_libraries)
        return next(desc for desc in self.libraries.values() if desc not in before)

    def close(self) -> None:
        """Discard an unapplied draft and invalidate its handles."""
        if not self._closed and not self._parent._closed:
            self._request("discard")
        self._closed = True
