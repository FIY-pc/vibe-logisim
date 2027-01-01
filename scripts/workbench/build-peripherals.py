"""Build the export library for desktop installations and standalone wheels."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
JAVA = ROOT / "crates/logisim-runtime/java"
SOURCES = [JAVA / "extensions/peripherals" / (name + ".java") for name in (
    "Artwork", "Formula", "InputSurface", "Inputs", "Panel", "VramPanel", "PeripheralLibrary",
)] + [JAVA / "native/vibe/peripherals/Vram.java"]
MANIFEST = b"Manifest-Version: 1.0\r\nLibrary-Class: vibe.peripherals.PeripheralLibrary\r\n\r\n"


def build(reader, output, javac, java):
    lock = json.loads((ROOT / "config/runtime-lock.json").read_text(encoding="utf-8"))
    if hashlib.sha256(reader.read_bytes()).hexdigest() != lock["artifacts"]["logisim.jar"]["sha256"]:
        raise ValueError("Unexpected Logisim-ITA API. Run npm run setup before building.")
    # The stock editor supplies the API. Never link to the workbench bridge,
    # a user's component library or test code.
    options = [javac, "-J-Xmx256m", "-proc:none", "--release", "8", "-Xlint:-options", "-encoding", "UTF-8"]
    with TemporaryDirectory() as directory:
        tmp = Path(directory)
        classes = tmp / "classes"
        subprocess.run([*options, "-cp", reader, "-d", classes, *SOURCES], check=True)
        entries = {
            "META-INF/MANIFEST.MF": MANIFEST,
            "META-INF/LICENSE": (ROOT / "LICENSE").read_bytes(),
            "META-INF/BUILD.txt": (JAVA / "extensions/peripherals-build.txt").read_bytes(),
        }
        for source in SOURCES:
            entries["META-INF/src/" + source.name] = source.read_bytes()
        for file in sorted(classes.rglob("*")):
            if file.is_dir():
                continue
            name = file.relative_to(classes).as_posix()
            data = file.read_bytes()
            if (not re.fullmatch(r"vibe/peripherals/[\w$]+\.class", name, re.ASCII)
                    or data[:8] != bytes.fromhex("cafebabe00000034")):
                raise ValueError(f"Unexpected Java 8 peripheral class: {name}")
            entries[name] = data
        library = tmp / "vibe-peripherals.jar"
        with ZipFile(library, "x") as archive:
            for name, data in entries.items():
                entry = ZipInfo(name, (2000, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)

        # Load the final library, using the linked runtime for desktop builds.
        tests = tmp / "tests"
        classpath = os.pathsep.join(map(str, (library, reader)))
        subprocess.run([*options, "-cp", classpath, "-d", tests,
                        JAVA / "tests/PeripheralLibraryTest.java"], check=True)
        subprocess.run([java, "-Xmx256m", "-Djava.awt.headless=true", "-cp",
                        str(tests) + os.pathsep + classpath, "vibe.peripherals.PeripheralLibraryTest"], check=True)
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(library, output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reader", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--javac", default="javac")
    parser.add_argument("--java", default="java")
    args = parser.parse_args()
    build(args.reader, args.output, args.javac, args.java)
