"""Terminal commands on top of the public document and experiment APIs."""
from __future__ import annotations

import argparse
import code
import json
import os
from pathlib import Path
import runpy
import sys

from . import Desktop, Project, SDKError, _guide


def _json_result(data, *, ok=True):
    # ASCII escapes keep redirected output valid even on a legacy Windows
    # code page. Existing top-level fields remain available to CLI clients.
    if not isinstance(data, dict):
        raise SDKError("Unexpected response. Check the SDK version.", code="PROTOCOL")
    print(json.dumps({**data, "ok": ok}))


def _inspect(args):
    from ._transport import Pipe
    pipe = Pipe()
    try:
        result = pipe.request("outline", path=str(Path(args.file).resolve()),
                              circuit=args.circuit, json=args.json)
    finally:
        pipe.close()
    if args.json:
        _json_result(result)
    else:
        print(result, end="")


def _render_drives(circuit, values):
    """Bind only requested inputs. Unrelated duplicate labels are harmless."""
    if not values:
        return {}
    drives = {}
    for part in circuit.components:
        if part.origin != "builtIn":
            continue
        if part.kind == "Pin" and part.attributes.get("output", "false") != "true":
            names = (part.label,)
        elif part.kind == "Button":
            names = (part.label, part.key)
        else:
            continue
        selected = [name for name in dict.fromkeys(names) if name in values]
        if len(selected) > 1:
            raise ValueError(f"Set the button only once, using either {part.label} or {part.key}")
        if selected:
            name = selected[0]
            if name in drives:
                raise SDKError(f"Multiple inputs match {name}. Use the Python API to select one.",
                               code="AMBIGUOUS")
            drives[name] = part
    for name in values:
        if name not in drives:
            raise SDKError(f"No input pin or button matches {name}", code="NOT_FOUND")
    return drives


def _render(args):
    values = {}
    for item in args.set:
        label, sep, number = item.rpartition("=")
        if not sep or not label or label in values:
            raise ValueError("Use one --set NAME=VALUE per input, without duplicate labels")
        try:
            value = int(number, 0)
        except ValueError:
            raise ValueError(f"Invalid integer for {label}: {number}") from None
        if not 0 <= value <= 0xFFFFFFFF:
            raise ValueError(f"{label} must be an unsigned 32-bit integer")
        values[label] = value
    if args.ticks is not None and not 0 <= args.ticks <= 1_000_000:
        raise ValueError("--ticks must be between 0 and 1000000")
    with Project.open(args.file) as doc:
        circuit = doc.main if args.circuit is None else doc.circuit(args.circuit)
        if values or args.ticks is not None:
            drives = _render_drives(circuit, values)
            with circuit.simulate(engine="rust", drives=drives, observe={}) as run:
                if values:
                    run.set(values)
                if args.ticks:
                    run.tick(args.ticks)
                result = run.render(args.output, scale=args.scale)
        else:
            result = circuit.render(args.output, scale=args.scale)
    if args.json:
        _json_result(result)
    else:
        for note in result["notes"]:
            print(note, file=sys.stderr)
        print(f"{args.output}  {result['width']} x {result['height']}")


def _diff(args):
    from dataclasses import asdict
    def capture(path):
        with Project.open(path, trust_libraries=args.trust_libraries) as project:
            c = project.circuit(args.circuit) if args.circuit is not None else project.main
            return c.snapshot(other_definitions=True)

    before = capture(args.before)
    after = capture(args.after)
    change = before.diff(after)
    if args.json:
        def part(p):
            return {**asdict(p), "attributes": dict(p.attributes)}

        _json_result(dict(
            circuit=before.name, before=before.revision, after=after.revision,
            added=[part(p) for p in change.added], removed=[part(p) for p in change.removed],
            modified=[[part(a), part(b)] for a, b in change.modified],
            interfaces=change.interfaces, added_wires=change.added_wires,
            removed_wires=change.removed_wires, splits=change.splits, joins=change.joins,
            driver_changes=[asdict(item) for item in change.driver_changes],
            other_definitions=change.other_definitions, dependencies_changed=change.dependencies_changed,
        ))
        return
    print(f"{before.name}  Components +{len(change.added)} -{len(change.removed)} "
          f"Modified {len(change.modified)}  Interface changes {len(change.interfaces)}")
    for symbol, parts in (("+", change.added), ("-", change.removed),
                          ("~", [b for _, b in change.modified])):
        for part in parts:
            print(f"  {symbol} {part.id}  {part.kind} {part.location}")
    for symbol, runs in (("+", change.added_wires), ("-", change.removed_wires)):
        for a, b in runs:
            print(f"  {symbol} Wire {a} -> {b}")
    print(f"Port bits split {len(change.splits)}  Joined {len(change.joins)}")
    def describe(bits):
        if bits and len(bits[0]) == 1:
            owner, end, _ = bits[0][0]
            if all(group == ((owner, end, i),) for i, group in enumerate(bits)):
                return f"{owner}[{end}]"
        return str(bits)

    for item in change.driver_changes:
        part, index = item.receiver
        print(f"  {part}[{index}] Driver  {describe(item.before)} -> {describe(item.after)}")
    if change.other_definitions:
        print("Other definitions changed  " + ", ".join(change.other_definitions))
    if change.dependencies_changed:
        print("Project dependencies changed")


def _open(args):
    """Launch a desktop on a file. This never pairs with an existing session."""
    app = args.app or os.environ.get("VIBE_SDK_APP")
    if not app or not Path(app).is_absolute() or not Path(app).is_file():
        raise ValueError("Use the desktop launcher or pass the absolute path to the app with --app.")
    path = Path(args.file).resolve(strict=True)
    if not path.is_file() or path.suffix.lower() != ".circ":
        raise ValueError("Choose a .circ file.")
    # Only inspect the file until the caller agrees to load dependencies.
    with Project.inspect(path) as drawing:
        if not args.trust_libraries and any(not d.startswith("#") for d in drawing.libraries.values()):
            raise ValueError("Opening external libraries can run code. Pass --trust-libraries only if you trust the source.")
    os.execv(app, [app, "--open-circuit", str(path)])


def _check(args):
    if args.cases is None:
        if args.before is not None or args.engine is not None or args.trust_libraries:
            raise SDKError("--before, --engine and --trust-libraries require a test file.",
                           code="INVALID_REQUEST")
        with Project.open(args.file) as project:
            report = project.check(circuit=args.circuit)
        if args.json:
            print(json.dumps(report.to_dict()))
        else:
            print(f"Circuits {len(report.circuits)}  Errors {len(report.errors)}  Warnings {len(report.warnings)}")
            for d in report.diagnostics:
                where = f"{d.circuit}/{d.component}" if d.component else d.circuit
                if d.location is not None:
                    where += f" {d.location}"
                bits = f"  Bits {', '.join(map(str, d.bits))}" if d.bits else ""
                print(f"  {d.severity}  {d.code}  {where}  {d.message}{bits}")
        return 0 if report.ok else 1

    from .cases import CircuitTest, _cases
    from .vectors import _load_json
    data = _load_json(args.cases)
    name = args.circuit
    if isinstance(data, dict) and "circuit" in data:
        test = CircuitTest._parse(data)
        if name is not None and test.circuit != name:
            raise ValueError("The circuit in the test file differs from --circuit.")
        name, cases = test.circuit, test.cases
    else:
        cases = _cases(data)

    def check(doc):
        with doc:
            return cases.check(doc.circuit(name) if name is not None else doc.main, engine=args.engine or "auto")

    def disk(path):
        return check(Project.open(path, trust_libraries=args.trust_libraries))

    before = disk(args.before) if args.before else None
    if args.live:
        report = check(Project.attach(args.file, window=args.window))
    else:
        report = disk(args.file)
    changes = before.compare(report) if before is not None else None
    ok = bool(report.total and report.passed == report.total and getattr(report, "completed", True)
              and not (changes and changes.incomparable))
    if args.json:
        result = report.to_dict()
        if changes is not None:
            result["before"] = before.to_dict()
            result["changes"] = changes.to_dict()
        if args.live:
            print(json.dumps(result, ensure_ascii=False))
        else:
            _json_result(result, ok=ok)
    else:
        source = ("Unsaved workspace" if report.dirty else "Workspace") if args.live else "File"
        print(f"{source}  |  {report.circuit}  |  {report.engine or 'No simulation'}")
        if report.total:
            print(f"Passed {report.passed}/{report.total}  Failed {len(report.failed)}  Unavailable {len(report.unavailable)}")
        else:
            print("Samples only. No expected values were supplied.")
        if changes is not None:
            print(f"Fixed {len(changes.fixed)}  Regressed {len(changes.regressed)}  Incomparable {len(changes.incomparable)}")
            for group, label in [(changes.regressed, "Regressed"), (changes.fixed, "Fixed"),
                                 (changes.still_failed, "Still failing"), (changes.incomparable, "Incomparable")]:
                for item in group:
                    reason = f"  {item.reason}" if item.reason else ""
                    previous = item.before if item.after and not item.reason else None
                    print(f"  {label}  {_describe(item.after or item.before, previous)}{reason}")
                    if label == "Still failing":
                        for key, state in (("fixed_outputs", "Fixed"), ("regressed_outputs", "Regressed")):
                            if names := getattr(item, key, ()):
                                print(f"    {state}  {', '.join(names)}")
        else:
            for row in report.rows:
                if row.status != "passed":
                    print(f"  {_describe(row)}")
    return 0 if ok else 1


def _observed(row):
    if hasattr(row, "tick"):
        return row.value if row.value is not None else row.bits or row.error or "No sample"
    if row.error:
        return row.error
    # Expectations are unsigned. Keep unknown/error bits intact.
    return _values({name: int(bits, 2) if bits and set(bits) <= {"0", "1"} else bits
                    for name, bits in row.actual.items()})


def _values(values):
    return " ".join(f"{name}={value}" for name, value in values.items())


def _describe(row, previous=None):
    value = _observed(row)
    if previous is not None and _observed(previous) != value:
        value = f"{_observed(previous)} -> {value}"
    if hasattr(row, "tick"):
        target = row.pin or f"{row.component}[{row.port}]"
        if row.driver is not None:
            target = f"Driver of {row.driver}" + (f" {target}" if row.component else "")
        return f"Tick {row.tick}  {target}  Expected {row.expected}  Observed {value}"
    return f"{_values(row.inputs)}  Expected {_values(row.expected)}  Observed {value}"


def _program(path, variables, argv):
    # Only a user-selected local script runs code. Never interpret a circuit as Python.
    path = Path(path).resolve(strict=True)
    if path.suffix != ".py" or not path.is_file():
        raise ValueError("Choose a .py file.")
    sys.argv[:] = [str(path), *argv]
    sys.path.insert(0, str(path.parent))
    runpy.run_path(str(path), init_globals=variables, run_name="__main__")


def _connect(args):
    app = args.app or os.environ.get("VIBE_SDK_APP")
    if not app:
        raise ValueError("Copy the connection command from the desktop app or specify its path with --app.")
    invitation = args.invitation
    args.invitation = None
    sys.argv[:] = [sys.argv[0]]
    print("Confirm the connection in the window that issued the invitation.", file=sys.stderr, flush=True)
    with Desktop.connect(app, invitation) as desk, desk.snapshot() as doc:
        variables = dict(doc=doc, desk=desk, Project=Project)
        if args.script and Path(args.script).suffix.lower() == ".json":
            from .cases import CircuitTest
            if args.args:
                raise ValueError("Pass a single JSON test file without extra arguments.")
            test = CircuitTest.load(args.script)
            report = test.check(doc)
            print(f"{report.circuit}  Passed {report.passed}/{report.total}")
            if report.failed:
                doc.show(report)
                print("Sent the first failing test to the desktop app.")
            if report.unavailable:
                print("Some tests could not run. Check the inputs, outputs and bit widths.", file=sys.stderr)
            return 0 if report.total and report.passed == report.total else 1
        if args.script:
            _program(args.script, variables, args.args)
            return
        banner = (f"Connected to {doc.main.name}  |  Circuits {len(doc.circuits)}\n"
                  "doc.main.components   List components\n"
                  "doc.simulate()        Start an independent simulation\n"
                  "doc.show(part)        Locate a component or port\n"
                  "doc = desk.snapshot() Read the latest version\n"
                  "exit()                Disconnect")
        # The packaged launcher disables site initialization (-S).
        variables.update(quit=sys.exit, exit=sys.exit)
        code.interact(local=variables, banner=banner, exitmsg="Disconnected.")


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    flags = argv[:argv.index("--")] if "--" in argv else argv
    json_errors = bool(flags and flags[0] in ("inspect", "diff", "check", "render") and "--json" in flags)

    class Parser(argparse.ArgumentParser):
        def error(self, message):
            if json_errors:
                raise SDKError(message, code="INVALID_REQUEST")
            super().error(message)

    parser = Parser(
        prog="vibelogisim",
        description="Build, check and simulate Logisim circuits.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=("Try it\n"
                "  vibelogisim run --example inverter\n"
                "  vibelogisim check DESIGN.circ\n"
                "  vibelogisim guide projects\n"
                "  vibelogisim guide --lang zh\n\n"
                "For an AI agent quick reference, run vibelogisim guide agent.\n"
                "Use vibelogisim COMMAND --help for details."),
    )
    commands = parser.add_subparsers(title="commands", metavar="COMMAND", required=True)
    info = commands.add_parser("inspect", help="List circuits and pins without loading external libraries")
    info.add_argument("file", metavar="DESIGN.circ", help="Circuit file to read")
    info.add_argument("--circuit", metavar="NAME", help="Show component IDs, types, positions and labels in one circuit")
    info.add_argument("--json", action="store_true", help="Print the result as JSON")
    info.set_defaults(handler=_inspect)
    diff = commands.add_parser("diff", help="Compare components, wires and signal drivers")
    diff.add_argument("before", metavar="BEFORE.circ", help="Original circuit file")
    diff.add_argument("after", metavar="AFTER.circ", help="Revised circuit file")
    diff.add_argument("--circuit", metavar="NAME", help="Compare this circuit in both files (default: each main circuit)")
    diff.add_argument("--trust-libraries", action="store_true",
                      help="Allow both files to load external libraries, which can run code")
    diff.add_argument("--json", action="store_true", help="Print the result as JSON")
    diff.set_defaults(handler=_diff)
    from .components import add_command
    add_command(commands)
    launch = commands.add_parser("open", help="Open a circuit in the desktop app",
                                 description="Launch the desktop app. Use live to work with an existing window.")
    launch.add_argument("file", metavar="DESIGN.circ", help="Circuit file to open")
    launch.add_argument("--app", metavar="PATH", help="Absolute path to the desktop executable")
    launch.add_argument("--trust-libraries", action="store_true",
                        help="Allow the app to load external libraries, which can run code")
    launch.set_defaults(handler=_open)
    render = commands.add_parser(
        "render", help="Draw a PNG or SVG without Java or a desktop",
        description="Draw a static schematic or a settled Rust simulation frame.",
        epilog=("Examples\n"
                "  vibelogisim render design.circ -o design.svg\n"
                "  vibelogisim render design.circ -o state.png --set A=1 --ticks 0"),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    render.add_argument("file", metavar="FILE.circ")
    render.add_argument("-o", "--output", required=True, help="New .png or .svg file (never overwritten)")
    render.add_argument("--circuit", help="Circuit name (default: main circuit)")
    render.add_argument("--scale", type=int, choices=range(1, 5), default=2, help="Output scale (default: 2)")
    render.add_argument("--set", metavar="NAME=VALUE", action="append", default=[],
                        help="Set an input label, button label or key before ticking (repeatable)")
    render.add_argument("--ticks", type=int, help="Advance this many oscillator ticks. Use 0 for power-on")
    render.add_argument("--json", action="store_true", help="Print render metadata as JSON")
    render.set_defaults(handler=_render)
    check = commands.add_parser(
        "check", help="Check wiring or run test cases",
        description="Check all circuits without simulation. Add a JSON test file to run functional tests instead.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=("Examples\n"
                "  vibelogisim check design.circ --circuit main\n"
                "  vibelogisim check design.circ cases.json --before old.circ --json\n\n"
                "Example cases.json for an inverter\n"
                '  [{"inputs": {"A": 0}, "expected": {"Y": 1}}]\n\n'
                "Use --before, --engine and --trust-libraries only with a test file.\n\n"
                "Exit codes\n"
                "  0  No static errors, or all expectations passed\n"
                "  1  Errors, failed tests or incomplete checks\n"
                "  2  Invalid input or command error"),
    )
    check.add_argument("file", metavar="DESIGN.circ", help="Circuit file to check")
    from .live import add_commands
    live = add_commands(commands).add_parser("check", help="Test the current circuit, including unsaved changes")
    live.add_argument("--file", metavar="PATH", help="Match an open document by path")
    live.add_argument("--window", metavar="ID", help="Use a window ID from live list")
    for command in (check, live):
        command.add_argument("cases", metavar="CASES.json", nargs="?" if command is check else None,
                             help="Test vectors or a sequence with ticks and watches")
        command.add_argument("--circuit", metavar="NAME",
                             help=("Check one circuit or select the target of the test cases"
                                   if command is check else "Select the circuit if the test file omits it"))
        command.add_argument("--engine", choices=["auto", "rust", "compatibility"],
                             help="Simulation engine for test cases (default: auto)")
        command.add_argument("--before", metavar="OLD.circ", help="Run the same test cases on a saved file and compare")
        command.add_argument("--trust-libraries", action="store_true",
                             help="Allow test files to load external libraries, which can run code")
        command.add_argument("--json", action="store_true", help="Print the report as JSON")
        command.set_defaults(handler=_check, live=command is live)
    connect = commands.add_parser("connect", help="Accept a one-time invitation from the desktop app")
    connect.add_argument("--app", metavar="PATH", help="Absolute path to the desktop executable")
    connect.add_argument("invitation", metavar="INVITATION", help="Invitation copied from the desktop app")
    connect.add_argument("script", nargs="?", metavar="SCRIPT.py|TEST.json",
                         help="Run a trusted script or a named test suite (default: interactive Python)")
    connect.add_argument("args", nargs=argparse.REMAINDER, help="Arguments passed to the script")
    connect.set_defaults(handler=_connect)
    guide = commands.add_parser(
        "guide", help="Browse offline guides, API entries and examples",
        description="Omit the topic to list installed guides and examples.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=("Examples\n"
                "  vibelogisim guide projects\n"
                "  vibelogisim guide sequence --lang zh\n"
                "  vibelogisim guide Simulation.read\n"
                "  vibelogisim guide examples/repair"),
    )
    guide.add_argument("topic", nargs="?", metavar="TOPIC", help="A guide name, class, member or examples/NAME")
    guide.add_argument("--lang", choices=("en", "zh"), default="en",
                       help="Guide language (default: en). API entries and example code are shared.")
    guide.add_argument("--json", action="store_true", help="Include local paths and the requested content in JSON")
    guide.set_defaults(handler=_guide.show)
    run = commands.add_parser("run", help="Run a Python script or a bundled example")
    run.add_argument("--example", action="store_true", help="Use a bundled example by name. See vibelogisim guide.")
    run.add_argument("script", metavar="SCRIPT.py|NAME", help="Path to a trusted script or the example name")
    run.add_argument("args", nargs=argparse.REMAINDER, help="Arguments passed to the script")
    run.set_defaults(handler=lambda args: _program(
        _guide.example(args.script) if args.example else args.script, {}, args.args))
    # Guides and output paths can include characters outside a redirected
    # Windows pipe’s code page. JSON remains ASCII safe.
    if argv[:1] in (["guide"], ["render"]) and hasattr(sys.stdout, "reconfigure"):
        if sys.stdout.isatty():
            sys.stdout.reconfigure(errors="backslashreplace")
        else:
            sys.stdout.reconfigure(encoding="utf-8")
    args = None
    try:
        args = parser.parse_args(argv)
        return args.handler(args)
    except (SDKError, OSError, ValueError) as exc:
        category = exc.code if isinstance(exc, SDKError) else "ERROR"
        if json_errors:
            _json_result({"error": {"code": category, "message": str(exc)}}, ok=False)
        elif getattr(args, "json", False):
            print(json.dumps({"error": {"code": category, "message": str(exc)}}, ensure_ascii=False))
        else:
            print(f"{category}  {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
