"""Check the shipped guides and run both quick starts from a caller's directory."""
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

SDK = Path(__file__).resolve().parents[2] / "sdk"


def read(path):
    return path.read_text(encoding="utf-8")


def check_links():
    docs = [*SDK.glob("*.md"), *(SDK / "python").glob("*.md"), *(SDK / "typescript").glob("*.md")]
    headings = {}
    for path in docs:
        headings[path] = {
            re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")
            for title in re.findall(r"^#+ (.*)$", read(path), re.M)
        }
    broken = []
    for path in docs:
        body = re.sub(r"^```[^\n]*\n.*?^```", "", read(path), flags=re.S | re.M)
        for link in re.findall(r"\]\(([^):\s]+)\)", body):
            file, _, anchor = link.partition("#")
            target = (path.parent / file).resolve() if file else path
            if not target.is_file() or (anchor and target in headings and anchor not in headings[target]):
                broken.append(f"{path.relative_to(SDK)} -> {link}")
    if broken:
        sys.exit("Broken guide links:\n" + "\n".join(broken))
    print(f"Checked {len(docs)} guides")


def check_inline_calls():
    """A second import or resource declaration in prose would bypass the runnable examples."""
    for page in ("README.md", "python/README.md", "typescript/README.md",
                 "python/sequence.md", "typescript/simulation.md"):
        body = read(SDK / page)
        programs = re.findall(r"^```(?:python|js)\n(.*?)^```", body, re.S | re.M)
        lines = {line.strip().rstrip(";") for code in programs for line in code.splitlines()}
        prose = re.sub(r"^```[^\n]*\n.*?^```", "", body, flags=re.S | re.M)
        for inline in re.findall(r"`([^`\n]+)`", prose):
            if (re.search(r"\busing\s+\w+\s*=|\bimport\s+|\bwith\s+.+\s+as\s+", inline)
                    and inline.rstrip(";") not in lines):
                raise ValueError(f"{page}: use the declaration from the tested example: {inline}")


def caller(folder, *, direct=False):
    """Copy the real Node package or place it at the documented relative import path."""
    from vibelogisim._transport import executable

    dest = folder / ("sdk/typescript" if direct else "node_modules/@vibe-logisim/sdk")
    shutil.copytree(SDK / "typescript/dist", dest / "dist")
    shutil.copyfile(SDK / "typescript/package.json", dest / "package.json")
    env = dict(os.environ, PYTHONPATH=str(SDK / "python"), PYTHONDONTWRITEBYTECODE="1")
    if not env.get("VIBE_SDK_APP"):
        env["VIBE_SDK_BIN"] = str(executable())
    return env


def run_intro(package, language, executable, expected):
    body = read(SDK / package / "README.md")
    example = body.split(f"```{language}\n", 1)[1].split("\n```", 1)[0]
    for success in (True, False):
        with TemporaryDirectory() as root:
            folder = Path(root)
            env = caller(folder, direct=True) if language == "js" else None
            script = folder / ("first.mjs" if language == "js" else "first.py")
            changed = example.replace("{0: 0, 1: 1}", "{0: 0, 1: 0}")
            if example == changed:
                raise ValueError("Update the negative control for " + package)
            script.write_text(example if success else changed, encoding="utf-8")
            command = [executable] if language == "js" else [executable, SDK / "python/vibe.py", "run"]
            out = subprocess.check_output([*command, script], cwd=root, env=env, text=True, timeout=50)
            saved = folder / "example.circ"
            if expected not in out or saved.is_file() != success:
                raise ValueError(f"{package} quick start: {out!r}, saved={saved.is_file()}")
    print(f"{package}: same signal, correct expectation saved, wrong expectation discarded")


def run_clock_examples():
    """Both languages use the same register. Check the examples exactly as printed."""
    if read(SDK / "python/examples/register.circ") != read(SDK / "typescript/examples/register.circ"):
        raise ValueError("Clock example circuits differ")
    for page, lang, suffix in [
        ("python/sequence.md", "python", "py"), ("typescript/simulation.md", "js", "mjs"),
    ]:
        guide = SDK / page
        body = read(guide)
        blocks = re.findall(rf"^```{lang}\n(.*?)^```", body, re.S | re.M)
        outputs = re.findall(r"^```text\n(.*?)^```", body, re.S | re.M)
        commands = body.split("```sh\n", 1)[1].split("\n```", 1)[0].splitlines()
        cases = [("rows", ["0 0 -", "1 0 failed"]), ("clock", ["1 9", "1 0", "1 0"])]
        for (name, expected), block, output, command in zip(cases, blocks, outputs, commands, strict=True):
            program = guide.parent / "examples" / f"{name}.{suffix}"
            if block != read(program) or output.splitlines() != expected:
                raise ValueError(f"Update {page} with the exact script and output for {name}")
            if lang == "python":
                shown = f"./vibelogisim run --example {name}"
                args = [sys.executable, "sdk/python/vibe.py", "run", "--example", name]
            else:
                shown = f"node sdk/typescript/examples/{name}.mjs"
                args = shown.split()
            if command != shown:
                raise ValueError(f"Unexpected command in {page}: {command!r}")
            out = subprocess.check_output(args, cwd=SDK.parent, text=True, timeout=50)
            if out.splitlines() != expected:
                raise ValueError(f"{program.name}: expected {expected!r}, got {out!r}")
        print(f"{page}: clock before input read 0, input before clock read 9, same tick after reset read 0")


def examples(page, lang, heading, count):
    section = read(SDK / page).split(heading + "\n", 1)[1]
    snippets = section.split(f"```{lang}\n")[1:count+1]
    return [s.split("\n```", 1)[0] for s in snippets]


def exchange(first, second, *, filename=None):
    with TemporaryDirectory() as root:
        folder = Path(root)
        env = caller(folder)
        (folder / "inverter.circ").write_bytes((SDK / "python/examples/inverter.circ").read_bytes())
        shutil.copyfile(SDK / "python/examples/register.circ", folder / "register.circ")
        outputs = []
        for program, code in (first, second):
            path = folder / ("check.mjs" if program == "node" else "check.py")
            path.write_text(code, encoding="utf-8")
            out = subprocess.check_output([program, path], cwd=root, env=env, text=True, timeout=50)
            outputs.append(out.splitlines())
        data = json.loads(read(folder / filename)) if filename else None
        return outputs, data


def run_captures():
    """Read and replay the other language's actual samples, without a decision table."""
    title = "把同一拍的三次读数交给另一个程序"
    py_write, py_read, py_port = examples("python/evidence.md", "python", title, 3)
    js_write, js_read, js_port = examples("typescript/timing.md", "js", title, 3)
    bits = "从选出的位查回接线"
    py_port += "\n" + examples("python/evidence.md", "python", bits, 1)[0]
    js_port += "\n" + examples("typescript/timing.md", "js", bits, 1)[0]
    for sender, receiver in [
        ((sys.executable, py_write), ("node", js_read + "\n" + js_port)),
        (("node", js_write), (sys.executable, py_read + "\n" + py_port)),
    ]:
        outputs, data = exchange(sender, receiver, filename="readings.json")
        if outputs != [[], ["1 1 9", "1 2 0", "1 3 0"]] or len(data["runs"]) != 1:
            raise ValueError(f"Unexpected capture: {outputs!r}")
    print("Both guides: shared input history, three same-tick stops, replay and wiring after bit selection")


def run_rows():
    """Pass a plan inside an ordinary user document. Repeated inputs must keep their own rows."""
    py, py_write, py_read = examples("python/timing.md", "python", "沿用自己的表格", 3)
    js, js_write, js_read = examples("typescript/timing.md", "js", "沿用自己的表格", 3)
    packets = []
    for sender, receiver in [
        ((sys.executable, py + "\n" + py_write), ("node", js_read)),
        (("node", js + "\n" + js_write), (sys.executable, py_read)),
    ]:
        outputs, data = exchange(sender, receiver, filename="job.json")
        if outputs != [["start 1", "hold 1", "end 0"], ["start passed", "hold failed", "end passed"]]:
            raise ValueError(f"Unexpected readings or verdicts: {outputs!r}")
        packets.append(data)
    if packets[0] != packets[1]:
        raise ValueError(f"Different row plans: {packets!r}")
    print("Both guides: same embedded plan, ordered readings and verdicts in both directions")


def run_revisions():
    """Exchange the two guides' original and revised plans in both directions."""
    py_edit, py_check = examples("python/timing.md", "python", "改一项，其余照旧", 2)
    js_edit, js_check = examples("typescript/timing.md", "js", "改一项，其余照旧", 2)
    py_edit += '\nreport.sequence.save("before.json")\nrevised.sequence.save("after.json")\n'
    js_edit += '\nawait report.sequence.save("before.json");\nawait revised.sequence.save("after.json");\n'
    for sender, receiver, first, second in [
        (sys.executable, "node", py_edit, js_check), ("node", sys.executable, js_edit, py_check),
    ]:
        outputs, _ = exchange((sender, first), (receiver, second))
        if outputs[1] != ["1 2", "1 1"]:
            raise ValueError(f"Expected one match overall and one revised match, got {outputs[1]!r}")
    print("Both guides: edited after close, exchanged both plans and verified changed checks")


def run_refresh_edits():
    """Execute both instructions on the same held frame, then remeasure each saved copy."""
    fixture = runpy.run_path(str(SDK / "python/examples/peripherals.py"))
    with TemporaryDirectory() as root:
        env = caller(Path(root))
        source = Path(root) / "mark.circ"
        fixture["make"](source, on_change=True)
        fixture["check"](source, on_change=True)
        saved = source.read_bytes()
        for page, lang, suffix, program in [
            ("python/peripherals.md", "python", "py", sys.executable),
            ("typescript/timing.md", "js", "mjs", "node"),
        ]:
            body = read(SDK / page).split("## 改已有屏幕为实时刷新\n", 1)[1]
            snippet = body.split(f"```{lang}\n", 1)[1].split("\n```", 1)[0]
            script = Path(root) / ("refresh." + suffix)
            script.write_text(snippet, encoding="utf-8")
            subprocess.run([program, script], cwd=root, env=env, check=True, timeout=50)
            output = Path(root) / "live.circ"
            if source.read_bytes() != saved:
                raise ValueError(f"{page}: changed the original")
            fixture["check"](output, on_change=False)
            output.unlink()
            print(f"{page}: preserved original, reopened and measured live copy")


if __name__ == "__main__":
    sys.path.insert(0, str(SDK / "python"))
    check_links()
    check_inline_calls()
    if read(SDK / "python/examples/inverter.circ") != read(SDK / "typescript/examples/inverter.circ"):
        sys.exit("Quick-start circuit fixtures differ")
    run_intro("python", "python", sys.executable, "(0, 1)")
    run_intro("typescript", "js", "node", "[ 0, 1 ]")
    run_clock_examples()
    run_rows()
    run_captures()
    run_revisions()
    run_refresh_edits()
