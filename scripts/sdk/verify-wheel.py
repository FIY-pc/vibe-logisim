"""Install one platform wheel offline, or verify the four files for a release."""
import argparse
from email.parser import BytesParser
import hashlib
from io import BytesIO
import json
import os
import posixpath
import re
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.parse import unquote
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[2]
LIBRARY = "vibelogisim/native/vibe-peripherals.jar"
PLATFORMS = {
    "linux-x64": "manylinux_2_28_x86_64",
    "win32-x64": "win_amd64",
    "darwin-arm64": "macosx_11_0_arm64",
    "darwin-x64": "macosx_11_0_x86_64",
}


def verify_library(archive):
    if archive.getinfo(LIBRARY).file_size > 256 * 1024:
        raise ValueError("Unexpected export library size")
    data = archive.read(LIBRARY)
    lock = json.loads((ROOT / "config/runtime-lock.json").read_text(encoding="utf-8"))
    if json.loads(archive.read("vibelogisim/native/peripherals.json")) != {
        "schema": 1,
        "logisim": {"sha256": lock["artifacts"]["logisim.jar"]["sha256"]},
        "peripheralsJarSha256": hashlib.sha256(data).hexdigest(),
    }:
        raise ValueError("Invalid peripheral API or library digest")

    sources = ("Artwork", "Formula", "InputSurface", "Inputs", "Panel", "PeripheralLibrary", "Vram", "VramPanel")
    metadata = {"META-INF/MANIFEST.MF", "META-INF/BUILD.txt", "META-INF/LICENSE"}
    metadata.update(f"META-INF/src/{name}.java" for name in sources)
    with ZipFile(BytesIO(data)) as jar:
        entries = set(jar.namelist())
        if (len(entries) != len(jar.infolist()) or not metadata <= entries
                or sum(m.file_size for m in jar.infolist()) > 1024 * 1024 or jar.testzip() is not None):
            raise ValueError("Invalid peripheral archive")
        for name in sources:
            jar.getinfo(f"vibe/peripherals/{name}.class")
        for name in entries - metadata:
            part = re.fullmatch(r"vibe/peripherals/(\w+)(?:\$[\w$]+)?\.class", name, re.ASCII)
            if not part or part[1] not in sources or jar.read(name)[:8] != bytes.fromhex("cafebabe00000034"):
                raise ValueError(f"Unexpected peripheral class: {name}")


def verify_guides(archive, files):
    prefix = "vibelogisim/_docs/sdk/python/"
    pages = {path.removeprefix(prefix) for path in files if path.startswith(prefix) and path.endswith(".md")}
    topics = {page for page in pages if "/" not in page} - {"README.md", "README.zh.md", "api.md"}
    if (len(topics) != 16 or "agent.md" not in topics
            or {f"zh/{p}" for p in topics} != {p for p in pages if p.startswith("zh/")}):
        raise ValueError("Incomplete English or Chinese guides")
    for page in pages:
        path = prefix + page
        text = archive.read(path).decode("utf-8")
        prose = re.sub(r"^```[^\n]*\n.*?^```", "", text, flags=re.S | re.M)
        for link in re.findall(r"\]\(([^):#\s]+)(?:#[^)]*)?\)", prose):
            target = posixpath.normpath(posixpath.join(posixpath.dirname(path), unquote(link)))
            if target not in files:
                raise ValueError(f"Missing wheel link from {page} to {link}")


def verify_files(folder, version, targets):
    expected = {f"vibelogisim-{version}-py3-none-{PLATFORMS[target]}.whl" for target in targets}
    actual = {p.name for p in folder.glob("*.whl")}
    if actual != expected:
        raise ValueError(f"Missing: {expected - actual}, unexpected: {actual - expected}")
    for name in sorted(expected):
        wheel = folder / name
        package = f"vibelogisim-{version}.dist-info"
        with ZipFile(wheel) as archive:
            files = archive.namelist()
            if len(set(files)) != len(files) or archive.testzip() is not None:
                raise ValueError(f"Invalid archive: {name}")
            metadata = BytesParser().parsebytes(archive.read(f"{package}/METADATA"), headersonly=True)
            if (metadata["Name"] != "vibelogisim" or metadata["Version"] != version
                    or metadata["Requires-Python"] != ">=3.10" or metadata.get_all("Requires-Dist")):
                raise ValueError(f"Invalid project metadata or unexpected dependencies: {name}")
            meta = archive.read(f"{package}/WHEEL").decode().splitlines()
            tag = name.removeprefix(f"vibelogisim-{version}-").removesuffix(".whl")
            if "Tag: " + tag not in meta or "Root-Is-Purelib: false" not in meta:
                raise ValueError(f"Wheel metadata does not match {name}")
            binary = "vibelogisim/bin/vibe-sdk" + (".exe" if name.endswith("win_amd64.whl") else "")
            if [f for f in files if f.startswith("vibelogisim/bin/") and not f.endswith("/")] != [binary]:
                raise ValueError(f"Invalid service in {name}")
            if not name.endswith("win_amd64.whl") and not archive.getinfo(binary).external_attr >> 16 & 0o111:
                raise ValueError(f"Service is not executable in {name}")
            verify_library(archive)
            verify_guides(archive, files)
            if any(f != LIBRARY and f.lower().endswith((".jar", ".class", ".pdb")) for f in files):
                raise ValueError(f"Unexpected runtime or debug symbols in {name}")
            if any(f.endswith((".ts", ".mjs", ".js")) for f in files):
                raise ValueError(f"Unexpected JavaScript or TypeScript in {name}")
            archive.getinfo(f"{package}/licenses/LICENSE")
            for component in ("logisim-rs", "logisim-sim-dependencies", "zerocopy", "circuit-rendering"):
                notice = f"LICENSE-{component}.txt"
                expected_text = (ROOT / "config/licenses" / f"{component}.txt").read_text(encoding="utf-8")
                actual_text = archive.read(f"{package}/licenses/{notice}").decode("utf-8")
                if not expected_text.strip() or actual_text.replace("\r\n", "\n") != expected_text:
                    raise ValueError(f"Invalid {notice} in {name}")
            for required in ("py.typed", "project.pyi", "_render.py", "_display.py", "_display_formula.py",
                             "_docs/apps/workbench/src/display/studio/README.md", "_docs/sdk/python/examples/inverter.circ",
                             "_docs/apps/workbench/src-tauri/src/external/protocol.md"):
                archive.getinfo("vibelogisim/" + required)
        print(hashlib.sha256(wheel.read_bytes()).hexdigest(), name, sep="  ", flush=True)


def verify_recipient(recipient):
    # The recipient has stock ITA and the files from the delivery, no SDK
    # and no peripheral JAR on the classpath. Save a copy and reopen it.
    # Some Windows JDKs lose non-ASCII command-line arguments. Keep the
    # Unicode install and project paths, passing them as cwd, not arguments.
    stock = recipient.parent / "stock"
    stock.mkdir()
    shutil.copyfile(ROOT / ".workbench-cache/Logisim-ITA.jar", stock / "Logisim-ITA.jar")
    shutil.copyfile(ROOT / "crates/logisim-runtime/java/tests/PeripheralExportTest.java",
                    stock / "PeripheralExportTest.java")
    subprocess.run(["javac", "-proc:none", "--release", "8", "-Xlint:-options", "-encoding", "UTF-8",
                    "-cp", "Logisim-ITA.jar", "-d", ".", "PeripheralExportTest.java"],
                   cwd=stock, check=True, timeout=60)
    classpath = os.pathsep.join(("../stock/Logisim-ITA.jar", "../stock"))
    subprocess.run(["java", "-Xmx256m", "-Djava.awt.headless=true", "-Duser.home=.", "-cp",
                    classpath, "PeripheralExportTest", "logisim/main.circ"],
                   cwd=recipient, check=True, timeout=60)


def smoke(wheel, version, check_ita):
    with TemporaryDirectory(prefix="SDK 电路 ") as directory:
        working = Path(directory)
        env = working / "venv"
        subprocess.run([sys.executable, "-I", "-m", "venv", env], check=True)
        scripts = env / ("Scripts" if os.name == "nt" else "bin")
        python = scripts / ("python.exe" if os.name == "nt" else "python")
        cli = scripts / ("vibelogisim.exe" if os.name == "nt" else "vibelogisim")
        subprocess.run([python, "-I", "-m", "pip", "install", "--no-index", "--no-deps", wheel],
                       check=True, cwd=working)
        isolated = {k: v for k, v in os.environ.items()
                    if not k.upper().startswith(("VIBE_", "PYTHON", "JAVA", "JDK", "NODE"))}
        isolated.update(PATH=str(scripts), HOME=str(working), PYTHONUTF8="1")
        def run(*args, code=0):
            result = subprocess.run(args, cwd=working, env=isolated, capture_output=True,
                                    text=True, encoding="utf-8", timeout=60)
            if result.returncode != code:
                raise RuntimeError(f"{args} exited {result.returncode}: {result.stdout} {result.stderr}")
            return result.stdout

        def query(*args, code=0):
            result = json.loads(run(cli, *args, "--json", code=code))
            if result["ok"] != (code == 0):
                raise ValueError(result)
            return result

        if "vibelogisim guide agent" not in run(cli, "--help"):
            raise ValueError("The installed CLI must point to its agent quick reference")
        run(python, "-I", "-c", """
import importlib.metadata, os, pathlib, shutil, sys
import vibelogisim
assert "vibelogisim guide agent" in vibelogisim.__doc__
from vibelogisim import Project, SDKError
from vibelogisim._transport import executable
assert importlib.metadata.version("vibelogisim") == sys.argv[1]
assert all(shutil.which(tool) is None for tool in ("java", "javac", "node", "vibe-sdk"))
package = pathlib.Path(vibelogisim.__file__).resolve().parent
assert package.is_relative_to(pathlib.Path(sys.prefix).resolve())
assert executable().parent == package / "bin"
with Project.new() as project, project.edit() as draft:
    c = draft.main
    y = c.output("Y", (240, 80))
    assert not draft.check().ok
    c.connect(c.input("A", (40, 80)), y)
    assert draft.check().ok
    project.apply(draft)
    project.save("直连.circ")
with Project.open("直连.circ") as project:
    assert project.check().ok
    with project.simulate() as sim:
        assert sim.engine == "rust"
        assert [sim.set(A=i).read("Y") for i in (0, 1)] == [0, 1]
    try:
        project.simulate(engine="compatibility")
    except SDKError as e:
        assert "VIBE_LOGISIM_JAR" in str(e) and "JDK" in str(e), e
    else:
        raise AssertionError("Unexpected compatibility runtime")
    with project.edit() as draft:
        reg = draft.main.place("Register", (400, 120), library="#Memory", width="4")
        assert reg["d"].width == 4 and reg["q"].width == 4
        reg.update(trigger="falling")
        c = draft.main
        split = c.place("Splitter", (240, 120), library="#Wiring", incoming="10", fanout="2",
                        **{f"bit{i}": "0" if i < 8 else "1" for i in range(10)})
        assert [p.width for p in split.ports] == [10, 8, 2]
        mux = c.place("Multiplexer", (500, 150), library="#Plexers", select="2", enable="false")
        assert mux["select"].width == 2
        assert c.place("Probe", (580, 150), library="#Wiring")[0].width is None
        before = draft.source()
        try:
            draft.main.place("RAM", (600, 120), library="#Memory", bus="combined")
        except SDKError as e:
            assert "VIBE_LOGISIM_JAR" in str(e) and "JDK" in str(e), e
            assert draft.source() == before
        else:
            raise AssertionError("Combined RAM must not be silently mapped to separate ports")
with Project.open(package / "_docs/sdk/python/examples/register.circ") as project:
    assert project.check().ok
    with project.simulate() as sim:
        assert sim.engine == "rust"
    assert project.main.one("Register").out.width == 4
""", version)
        run(python, "-I", "-c", """
import pathlib
from vibelogisim import Project
with Project.new() as project, project.edit() as draft:
    c = draft.main
    io = c.peripherals
    pixels = io.pixel_screen((300, 100), width=32, height=32)
    text = io.text_screen((300, 400), bits=16)
    for screen, word in ((pixels, 0xe0), (text, 0x1e41)):
        with screen.edit() as drawing:
            drawing["screen"] = dict(x=80, y=-20, extent=180)
        io.mouse((40, screen.location[1])).attach(screen)
        for name, pin in screen.signals.items():
            at = (180, pin.location[1])
            if name == "Clk":
                driver = c.place("Clock", at, library="#Wiring")
            else:
                value = {"Addr": 9, "Data": word, "WE": 1, "Clr": 0}[name]
                driver = c.place("Constant", at, library="#Wiring", width=str(pin.width), value=hex(value))
            c.connect(driver.out, pin)
    project.apply(draft)
    project.save("screens.circ")
with Project.open("screens.circ") as project:
    io = project.main.peripherals
    pixels, text = io.displays
    assert len(io.mice) == 2
    for mouse, screen in zip(io.mice, (pixels, text)):
        assert screen.drawing["screen"]["extent"] == 180
        assert mouse.mapping["attachment"]["screenId"] == screen.drawing["screenId"]
    with project.simulate() as sim:
        assert sim.engine == "rust"
        assert sim.vram(pixels)[9] == sim.vram(text)[9] == 0
        sim.tick()
        assert sim.vram(pixels)[9] == 0xe0
        assert sim.vram(text)[9] == 0x1e41
        assert sim.render("live.svg")["ticks"] == sim.ticks == 1
        svg = pathlib.Path("live.svg").read_text(encoding="utf-8")
        assert '#ff0000' in svg and '#ffff55' in svg and '<title>A</title>' in svg
    receipt = project.export("screens.zip")
    assert receipt["logisim"]["status"] == "included", receipt
# SDK exports cannot ask permission to change refresh timing.
with Project.new() as project, project.edit() as draft:
    c = draft.main
    display = c.peripherals.display((300, 100), inputs={"A": 1}, update={"onChange": "A"}, layers=[])
    c.connect(c.input("A", (180, 100)), display.signals["A"])
    project.apply(draft)
    receipt = project.export("triggered.zip")
    assert receipt["logisim"]["status"] == "unavailable" and receipt["logisim"]["reason"], receipt
""")
        static = query("render", "直连.circ", "-o", "pins.png")
        if static["format"] != "png" or not (working / "pins.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("The installed CLI did not render a PNG")
        recipient = working / "recipient"
        run(python, "-I", ROOT / "scripts/workbench/peripheral_project.py", recipient)
        library = "logisim/libraries/vibe-peripherals.jar"
        with ZipFile(wheel) as installed, ZipFile(working / "screens.zip") as screens:
            expected = installed.read(LIBRARY)
            if screens.read(library) != expected or (recipient / library).read_bytes() != expected:
                raise ValueError("The delivered library differs from the installed one")
        with ZipFile(working / "triggered.zip") as triggered:
            if (not any(n.startswith("project/") and n.endswith(".circ") for n in triggered.namelist())
                    or any(n.startswith("logisim/") for n in triggered.namelist())):
                raise ValueError("Expected only the editable project for a triggered panel")
        if check_ita:
            verify_recipient(recipient)
        design = "直连.circ"
        query("check", design)
        query("inspect", design)
        query("diff", design, design)
        missing = query("check", "missing.circ", code=2)
        if not missing["error"]["message"]:
            raise ValueError(missing)
        (working / "broken.circ").write_text(
            '<project source="2.16.2.2" version="1.0"><main name="main"/>'
            '<circuit name="main"><comp name="Lost" loc="(40,50)"/></circuit></project>', encoding="utf-8")
        if query("check", "broken.circ", code=1)["diagnostics"][0]["code"] != "MISSING_SUBCIRCUIT":
            raise ValueError("Missing subcircuit was not reported")
        run(cli, "guide", "Project.check")
        en = json.loads(run(cli, "guide", "--json"))["guides"]
        zh = json.loads(run(cli, "guide", "--lang", "zh", "--json"))["guides"]
        if en.keys() != zh.keys() or len(en) != 18 or "agent" not in en:
            raise ValueError("Incomplete guide index")
        for topic in en.keys() - {"README", "api"}:
            path = Path(en[topic]["path"])
            other = Path(zh[topic]["path"])
            if (other != path.parent / "zh" / path.name
                    or f"[中文](zh/{path.name})" not in path.read_text(encoding="utf-8")
                    or f"[English](../{path.name})" not in other.read_text(encoding="utf-8")):
                raise ValueError(f"Missing language switch for {topic}")
        for topic in ("agent", "projects"):
            if (run(cli, "guide", topic) != Path(en[topic]["path"]).read_text(encoding="utf-8")
                    or run(cli, "guide", topic, "--lang", "zh") != Path(zh[topic]["path"]).read_text(encoding="utf-8")):
                raise ValueError(f"The CLI did not read the installed guides for {topic}")
        for example in ("inverter", "repair", "clock", "rows", "continuity", "handshake", "ram", "reuse", "peripherals"):
            run(cli, "run", "--example", example)
        run(cli, "run", "--example", "register_bank", "bank.circ", "--count", "3", "--falling", "2")
        cases = {"circuit": "main", "cases": [{"inputs": {"A": bit}, "expected": {"Y": bit}} for bit in (0, 1)]}
        (working / "direct.json").write_text(json.dumps(cases), encoding="utf-8")
        batch = json.loads(run(cli, "run", "--example", "batch", "direct.json", design))
        if batch["status"] != "passed" or batch["passed"] != 2:
            raise ValueError(f"Unexpected batch result: {batch}")
        print("Installed SDK, CLI, static diagnostics, Rust simulation, memory, VRAM, panels, export and save/reopen passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("version")
    parser.add_argument("--install", choices=PLATFORMS)
    parser.add_argument("--check-ita", action="store_true",
                        help="Also run the exported project with stock ITA and a JDK on the recipient side")
    opts = parser.parse_args()
    if opts.check_ita and not opts.install:
        parser.error("--check-ita requires --install")
    folder = opts.directory.resolve()
    verify_files(folder, opts.version, [opts.install] if opts.install else PLATFORMS)
    if opts.install:
        smoke(next(folder.glob("*.whl")), opts.version, opts.check_ita)
