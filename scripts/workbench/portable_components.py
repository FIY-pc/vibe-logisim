"""Build and relocate the trusted component from the packaged SDK guide."""
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile


def check(app):
    command = [sys.executable, "-I", "-B", "-S", "-X", "utf8", app]

    def cli(folder, *args):
        run = subprocess.run([*command, *args], cwd=folder, capture_output=True, timeout=120,
                             encoding="utf-8", errors="replace")
        if run.returncode:
            raise RuntimeError(f"{args}: {run.stdout}\n{run.stderr}")
        return run.stdout

    with TemporaryDirectory() as temp:
        root = Path(temp)
        sender = root / "示例 工程"
        (sender / "src/demo").mkdir(parents=True)
        (sender / "assets/demo").mkdir(parents=True)
        guide = cli(sender, "guide", "components")
        sources = re.findall(r"^`{3}java\n(.*?)^`{3}", guide, re.M | re.S)
        for name, code in zip(["InverterLibrary", "DemoNot"], sources, strict=True):
            (sender / f"src/demo/{name}.java").write_text(code, encoding="utf-8")
        (sender / "assets/demo/label.txt").write_text("反相器\n", encoding="utf-8")
        entry = "demo.InverterLibrary"
        meta = json.loads(cli(sender, "components", "src", "--library", entry,
                              "--resources", "assets", "-o", "lib/demo.jar", "--json"))
        assert meta["libraryClass"] == entry
        jar = sender / meta["path"]
        with ZipFile(jar) as library:
            assert library.read("demo/label.txt").decode().strip() == "反相器"
            assert b"Library-Class: demo.InverterLibrary\r\n" in library.read("META-INF/MANIFEST.MF")
        example = re.findall(r"^`{3}python\n(.*?)^`{3}", guide, re.M | re.S)[-1]
        (sender / "send.py").write_text(example, encoding="utf-8")
        cli(sender, "run", "send.py")
        archive = (sender / "demo.zip").rename(root / "demo.zip")
        shutil.rmtree(sender)
        recipient = root / "另一处"
        with ZipFile(archive) as package:
            package.extractall(recipient)
        (recipient / "test.py").write_text("""
from vibelogisim import Project

with Project.open("project/main.circ", trust_libraries=True) as project:
    with project.simulate() as run:
        print([run.set(A=x).read("Y") for x in (0, 1, 1, 0)])
""", encoding="utf-8")
        observed = cli(recipient, "run", "test.py").strip()
        assert observed.splitlines()[-1] == "[1, 0, 0, 1]", observed
        print("Logisim component compiled, packaged and simulated after relocation", observed)


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve(strict=True))
