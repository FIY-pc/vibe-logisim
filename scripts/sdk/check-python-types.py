"""Check an installed SDK wheel with mypy from a clean caller's directory."""

import os
import shutil
import subprocess
import sys
from importlib.metadata import distribution
from pathlib import Path
from tempfile import TemporaryDirectory

SDK = Path(__file__).resolve().parents[2] / "sdk/python"


def main():
    source = SDK / "vibelogisim"
    installed = Path(distribution("vibelogisim").locate_file("vibelogisim"))
    if installed.resolve() == source.resolve():
        sys.exit("Install the built wheel in a fresh environment before checking its types.")
    stubs = sorted(source.glob("*.pyi"))
    for path in [source / "py.typed", *stubs]:
        copy = installed / path.name
        if not copy.is_file() or copy.read_bytes() != path.read_bytes():
            sys.exit(f"Wheel is missing the current {path.name}")

    # Avoid resolving imports via the checkout, including a developer's MYPYPATH.
    env = os.environ.copy()
    env.pop("MYPYPATH", None)
    with TemporaryDirectory() as directory:
        shutil.copy(SDK / "tests/typing_contract.py", directory)
        examples = Path(directory) / "examples"
        examples.mkdir()
        for path in (SDK / "examples").glob("*.py"):
            shutil.copy(path, examples)

        def run(module, *args):
            subprocess.run([sys.executable, "-I", "-m", module, *args], check=True, cwd=directory, env=env)

        # Check exactly the modules with shipped stubs against their runtime signatures.
        # Before 3.12, CPython's tuple subclass layout marks Matches as a
        # disjoint base. Signatures don't vary with that layout.
        layout = ("--ignore-disjoint-bases",) if sys.version_info < (3, 12) else ()
        run("mypy.stubtest", *layout, *("vibelogisim." + stub.stem for stub in stubs))
        options = ("--python-version", "3.10", "--python-executable", sys.executable)
        run("mypy", *options, "--strict", "typing_contract.py")
        run("mypy", *options, "--check-untyped-defs", "examples")


if __name__ == "__main__":
    main()
