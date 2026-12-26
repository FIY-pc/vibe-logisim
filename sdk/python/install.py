"""Create a local development environment from this checkout's built SDK and runtimes."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import venv


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="New virtual environment directory")
    parser.add_argument("--release", action="store_true")
    args = parser.parse_args()
    package = Path(__file__).resolve().parent
    root = package.parents[1]
    target = Path(os.environ.get("CARGO_TARGET_DIR", root / "target"))
    name = "vibe-sdk.exe" if os.name == "nt" else "vibe-sdk"
    binary = target / ("release" if args.release else "debug") / name
    resources = {
        "Logisim-ITA.jar": "VIBE_LOGISIM_JAR",
        "logisim-ita-cn-20200118.exe": "VIBE_LOGISIM_LEGACY_JAR",
    }
    runtimes = {n: Path(os.environ.get(key, root / ".workbench-cache" / n))
                for n, key in resources.items()}
    for source in (binary, *runtimes.values()):
        if not source.is_file():
            parser.error(f"Missing {source}. Run npm run setup and build vibe-circuit-sdk first.")
    dest = args.destination.absolute()
    dest.mkdir(parents=True, exist_ok=False)
    scripts = dest / ("Scripts" if os.name == "nt" else "bin")
    python = scripts / ("python.exe" if os.name == "nt" else "python")
    if uv := shutil.which("uv"):
        subprocess.run([uv, "venv", "--python", sys.executable, dest], check=True)
        subprocess.run([uv, "pip", "install", "--python", python, package], check=True)
    else:
        venv.create(dest, with_pip=True)
        subprocess.run([python, "-m", "pip", "install", package], check=True)
    shutil.copy2(binary, scripts / name)
    native = dest / "share" / "vibelogisim" / "native"
    for directory in ("native", "observer/src"):
        source = root / "crates/logisim-runtime/java" / directory
        for file in source.rglob("*.java"):
            to = native / "src" / file.relative_to(source)
            to.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(file, to)
    for filename, source in runtimes.items():
        shutil.copy2(source, native / filename)
    for file in ("screenLayout.ts", "studio/definition.ts", "studio/formula.ts", "studio/text.ts"):
        to = native.parent / "display" / file
        to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / "apps/workbench/src/display" / file, to)
    # Keep the two source-relative guide links (and the protocol's backlink)
    # valid after moving the installed SDK away from the checkout.
    for relative in ("apps/workbench/src/display/studio/README.md",
                     "apps/workbench/src-tauri/src/external/protocol.md"):
        to = native.parent / relative
        to.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(root / relative, to)
    subprocess.run([python, "-I", package / "examples/repair.py"], check=True)
    print(python)


if __name__ == "__main__":
    main()
