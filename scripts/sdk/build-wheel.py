"""Package a prebuilt standalone vibe-sdk in an isolated platform wheel."""
import argparse
import hashlib
import json
from pathlib import Path
import os
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parents[2]
SDK = Path("sdk/python")
SOURCES = [
    SDK.as_posix(), "crates/logisim-runtime/java/native", "crates/logisim-runtime/java/observer/src",
    "apps/workbench/src-tauri/src/external/protocol.md",
    "apps/workbench/src/display/studio/README.md",
]
NOTICES = ("logisim-rs", "logisim-sim-dependencies", "zerocopy", "circuit-rendering")


def prepare_description(package):
    # PyPI renders Markdown outside the repository. Keep the offline guide
    # unchanged and point only the package description to the matching tag.
    manifest = package / "pyproject.toml"
    text = manifest.read_text(encoding="utf-8")
    project = tomllib.loads(text)["project"]
    version = project["version"]
    base = f"{project['urls']['Source']}/blob/v{version}/sdk/python/"
    readme = (package / project["readme"]).read_text(encoding="utf-8")
    description = re.sub(r"\]\(([^)#\s][^)\s]*)\)",
                         lambda m: "](" + urljoin(base, m[1]) + ")", readme)
    (package / "PYPI.md").write_text(description, encoding="utf-8")
    updated = text.replace('readme = "README.md"', 'readme = "PYPI.md"')
    if tomllib.loads(updated)["project"]["readme"] != "PYPI.md":
        raise ValueError("Expected README.md as the Python project description")
    manifest.write_text(updated, encoding="utf-8")
    return version


def build(binary, output):
    # Don't let a previous build, a virtualenv or a private example into a wheel.
    paths = subprocess.check_output(["git", "ls-files", "-z", "--", *SOURCES], cwd=ROOT)
    with TemporaryDirectory() as directory:
        stage = Path(directory)
        for relative in paths.decode().split("\0"):
            if not relative:
                continue
            source = ROOT / relative
            if source.is_symlink() or not source.is_file():
                raise ValueError(f"Expected a regular file at {relative}")
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
        package = stage / SDK
        shutil.copyfile(ROOT / "LICENSE", package / "LICENSE")
        for notice in NOTICES:
            shutil.copyfile(ROOT / f"config/licenses/{notice}.txt", package / f"LICENSE-{notice}.txt")

        # Ship just the fixed export library. The API used for compilation
        # stays on the builder and is checked against the runtime lock.
        reader = ROOT / ".workbench-cache/Logisim-ITA.jar"
        library = stage / "native/vibe-peripherals.jar"
        subprocess.run([sys.executable, "-X", "utf8", ROOT / "scripts/workbench/build-peripherals.py",
                        reader, library], check=True)
        library.with_name("peripherals.json").write_text(json.dumps({
            "schema": 1,
            "logisim": {"sha256": hashlib.sha256(reader.read_bytes()).hexdigest()},
            "peripheralsJarSha256": hashlib.sha256(library.read_bytes()).hexdigest(),
        }, indent=2) + "\n", encoding="utf-8")

        version = prepare_description(package)
        raw = stage / "raw"
        subprocess.run(
            [sys.executable, "-m", "build", "--wheel", "--no-isolation", "--outdir", raw],
            cwd=package, env=dict(os.environ, VIBE_SDK_WHEEL_BINARY=str(binary.resolve(strict=True))),
            check=True,
        )
        wheel, = raw.glob("*.whl")
        if not wheel.name.startswith(f"vibelogisim-{version}-py3-none-") or wheel.name.endswith("-any.whl"):
            raise ValueError(f"Unexpected platform wheel: {wheel.name}")

        output.mkdir(parents=True, exist_ok=True)
        if sys.platform == "linux":
            # Verify the actual ELF dependencies and symbol versions before tagging.
            subprocess.run(["auditwheel", "show", wheel], check=True)
            subprocess.run(["auditwheel", "repair", "--only-plat", "--plat", "manylinux_2_28_x86_64",
                            "-w", output, wheel], check=True)
        else:
            shutil.copyfile(wheel, output / wheel.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("binary", type=Path)
    parser.add_argument("--outdir", type=Path, default=Path("dist"))
    args = parser.parse_args()
    build(args.binary, args.outdir)
