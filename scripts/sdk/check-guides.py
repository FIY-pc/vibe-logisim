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
from urllib.parse import unquote

SDK = Path(__file__).resolve().parents[2] / "sdk"


def read(path):
    return path.read_text(encoding="utf-8")


def prose(path):
    return re.sub(r"^```[^\n]*\n.*?^```", "", read(path), flags=re.S | re.M)


def check_pairs():
    from vibelogisim._guide import TOPICS

    root = SDK / "python"
    for directory, label, prefix in [(root, "中文", "zh/"), (root / "zh", "English", "../")]:
        pages = {p.stem for p in directory.glob("*.md")}
        if directory == root:
            pages -= {"README", "README.zh", "api"}
        if pages != set(TOPICS):
            sys.exit(f"Guide list differs in {directory}: {sorted(pages ^ set(TOPICS))}")
        for topic in TOPICS:
            path = directory / f"{topic}.md"
            body = read(path)
            header = body.splitlines()[:3]
            if (len(header) != 3 or not re.fullmatch(r"# \S.*", header[0])
                    or header[1:] != ["", f"[{label}]({prefix}{topic}.md)"]):
                sys.exit(f"Expected a title and language link at the top of {path}")
            if bool(re.search(r"[\u4e00-\u9fff]", header[0])) != (directory != root):
                sys.exit(f"Unexpected title language in {path}")
            # Includes excerpts that need a running desktop or a file from a previous step.
            for match in re.finditer(r"^```(python|json)\n(.*?)^```", body, re.S | re.M):
                language, code = match.groups()
                line = body.count("\n", 0, match.start()) + 2
                if language == "python":
                    compile(code, f"{path}:{line}", "exec")
                else:
                    try:
                        json.loads(code)
                    except ValueError as exc:
                        sys.exit(f"{path}:{line}: {exc}")


def check_links():
    docs = [*SDK.glob("*.md"), *(SDK / "python").glob("*.md"),
            *(SDK / "python/zh").glob("*.md"), *(SDK / "typescript").glob("*.md")]
    headings = {}
    for path in docs:
        body = prose(path)
        headings[path] = {
            re.sub(r"[^\w -]", "", title.lower()).replace(" ", "-")
            for title in re.findall(r"^#+ (.*)$", body, re.M)
        }
        headings[path].update(re.findall(r'<a id="([^"]+)"></a>', body))
    broken = []
    # Also preserve the deep links from the plugin and the guide maintainer notes.
    sources = [SDK.parent / page for page in ("plugins/codex/README.md", "scripts/sdk/README.md")]
    for path in docs + sources:
        for link in re.findall(r"\]\(([^):\s]+)\)", prose(path)):
            file, _, anchor = link.partition("#")
            target = (path.parent / unquote(file)).resolve() if file else path
            if path in sources and SDK not in target.parents:
                continue
            if not target.is_file() or (anchor and target in headings and unquote(anchor) not in headings[target]):
                broken.append(f"{path.relative_to(SDK.parent)} -> {link}")
    if broken:
        sys.exit("Broken guide links:\n" + "\n".join(broken))
    print(f"Checked {len(docs)} guides")


def check_inline_calls():
    """A second import or resource declaration in prose would bypass the runnable examples."""
    for page in ("README.md", "python/README.md", "typescript/README.md",
                 "python/sequence.md", "python/zh/sequence.md", "typescript/simulation.md"):
        body = read(SDK / page)
        programs = re.findall(r"^```(?:python|js)\n(.*?)^```", body, re.S | re.M)
        lines = {line.strip().rstrip(";") for code in programs for line in code.splitlines()}
        for inline in re.findall(r"`([^`\n]+)`", prose(SDK / page)):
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


def run_agent_example():
    """Exercise the edits and compare the CLI and Python pictures from an empty directory."""
    def blocks(page):
        return re.findall(r"^```(python|sh)\n(.*?)^```", read(SDK / page), re.S | re.M)

    snippets = blocks("python/agent.md")
    if snippets != blocks("python/zh/agent.md"):
        raise ValueError("The agent guides must use the same Python and CLI examples")
    build, branch, render = (code for lang, code in snippets if lang == "python")
    commands, pictures = (code for lang, code in snippets if lang == "sh")
    with TemporaryDirectory() as root:
        script = Path(root) / "build.py"
        script.write_text("\n".join([build, branch, render]), encoding="utf-8")
        cli = [sys.executable, SDK / "python/vibe.py"]
        subprocess.run([*cli, "run", script], cwd=root, check=True, timeout=50)
        results = {}
        for command, expected in zip(commands.splitlines(), ("inspect", "check", "diff"), strict=True):
            program, action, *args = command.split()
            if (program, action) != ("vibelogisim", expected):
                raise ValueError(f"Unexpected agent command: {command}")
            result = json.loads(subprocess.check_output([*cli, action, *args], cwd=root, timeout=50))
            if not result["ok"]:
                raise ValueError(f"{command}: {result}")
            results[action] = result
        delta = results["diff"]
        labels = [part["attributes"]["label"] for part in delta["added"]]
        if labels != ["Copy"] or delta["removed"] or delta["modified"]:
            raise ValueError(f"Expected one extra output on the half adder: {delta}")
        for command, reference in zip(pictures.splitlines(), ("plan.svg", "state.png"), strict=True):
            program, action, *args = command.split()
            if (program, action) != ("vibelogisim", "render"):
                raise ValueError(f"Unexpected render command: {command}")
            subprocess.run([*cli, action, *args], cwd=root, check=True, timeout=50)
            output = Path(root) / args[args.index("-o") + 1]
            if not output.stat().st_size or output.read_bytes() != (Path(root) / reference).read_bytes():
                raise ValueError(f"The CLI and Python examples disagree: {command}")
    print("agent: checked the half adder, its extra output and both static and live drawings")


def run_clock_examples():
    """Both SDKs use the same register. Check both translations exactly as printed."""
    if read(SDK / "python/examples/register.circ") != read(SDK / "typescript/examples/register.circ"):
        raise ValueError("Clock example circuits differ")
    for page, lang, suffix in [
        ("python/sequence.md", "python", "py"), ("python/zh/sequence.md", "python", "py"),
        ("typescript/simulation.md", "js", "mjs"),
    ]:
        guide = SDK / page
        body = read(guide)
        blocks = re.findall(rf"^```{lang}\n(.*?)^```", body, re.S | re.M)
        outputs = re.findall(r"^```text\n(.*?)^```", body, re.S | re.M)
        commands = body.split("```sh\n", 1)[1].split("\n```", 1)[0].splitlines()
        cases = [("rows", ["0 0 -", "1 0 failed"]), ("clock", ["1 9", "1 0", "1 0"])]
        for (name, expected), block, output, command in zip(cases, blocks, outputs, commands, strict=True):
            program = SDK / page.split("/")[0] / "examples" / f"{name}.{suffix}"
            if block != read(program) or output.splitlines() != expected:
                raise ValueError(f"Update {page} with the exact script and output for {name}")
            if lang == "python":
                shown = f"vibelogisim run --example {name}"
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
    text = read(SDK / page)
    title = re.search(rf"^(#+) {re.escape(heading)}$", text, re.M)
    if not title:
        raise ValueError(f"{page}: missing heading {heading!r}")
    section = re.split(r"^#{1,2} ", text[title.end():], maxsplit=1, flags=re.M)[0]
    snippets = re.findall(rf"^```{lang}\n(.*?)^```", section, re.M | re.S)
    if len(snippets) < count:
        raise ValueError(f"{page}: expected {count} examples under {heading!r}")
    return snippets[:count]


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


def run_captures(directory):
    """Read and replay the other language's actual samples, without a decision table."""
    title = "把同一拍的三次读数交给另一个程序"
    py_title = "Share three readings at the same tick" if directory == "python" else title
    py_write, py_read, py_port = examples(f"{directory}/evidence.md", "python", py_title, 3)
    js_write, js_read, js_port = examples("typescript/timing.md", "js", title, 3)
    bits = "从选出的位查回接线"
    py_bits = "Trace a bit to its wire" if directory == "python" else bits
    py_port += "\n" + examples(f"{directory}/evidence.md", "python", py_bits, 1)[0]
    js_port += "\n" + examples("typescript/timing.md", "js", bits, 1)[0]
    for sender, receiver in [
        ((sys.executable, py_write), ("node", js_read + "\n" + js_port)),
        (("node", js_write), (sys.executable, py_read + "\n" + py_port)),
    ]:
        outputs, data = exchange(sender, receiver, filename="readings.json")
        if outputs != [[], ["1 1 9", "1 2 0", "1 3 0"]] or len(data["runs"]) != 1:
            raise ValueError(f"Unexpected capture: {outputs!r}")
    print(f"{directory} and typescript: shared input history, three same-tick stops, replay and wiring after bit selection")


def run_rows(directory):
    """Pass a plan inside an ordinary user document. Repeated inputs must keep their own rows."""
    title = "Use your own table" if directory == "python" else "沿用自己的表格"
    py, py_write, py_read = examples(f"{directory}/timing.md", "python", title, 3)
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
    print(f"{directory} and typescript: same embedded plan, ordered readings and verdicts in both directions")


def run_revisions(directory):
    """Exchange the two guides' original and revised plans in both directions."""
    title = "Change one expectation" if directory == "python" else "改一项，其余照旧"
    py_edit, py_check = examples(f"{directory}/timing.md", "python", title, 2)
    js_edit, js_check = examples("typescript/timing.md", "js", "改一项，其余照旧", 2)
    py_edit += '\nreport.sequence.save("before.json")\nrevised.sequence.save("after.json")\n'
    js_edit += '\nawait report.sequence.save("before.json");\nawait revised.sequence.save("after.json");\n'
    for sender, receiver, first, second in [
        (sys.executable, "node", py_edit, js_check), ("node", sys.executable, js_edit, py_check),
    ]:
        outputs, _ = exchange((sender, first), (receiver, second))
        if outputs[1] != ["1 2", "1 1"]:
            raise ValueError(f"Expected one match overall and one revised match, got {outputs[1]!r}")
    print(f"{directory} and typescript: edited after close, exchanged both plans and verified changed checks")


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
            ("python/zh/peripherals.md", "python", "py", sys.executable),
            ("typescript/timing.md", "js", "mjs", "node"),
        ]:
            title = "Switch a panel to live refresh" if page == "python/peripherals.md" else "改已有屏幕为实时刷新"
            snippet = examples(page, lang, title, 1)[0]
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
    check_pairs()
    check_links()
    check_inline_calls()
    if read(SDK / "python/examples/inverter.circ") != read(SDK / "typescript/examples/inverter.circ"):
        sys.exit("Quick-start circuit fixtures differ")
    run_intro("python", "python", sys.executable, "(0, 1)")
    run_intro("typescript", "js", "node", "[ 0, 1 ]")
    run_agent_example()
    run_clock_examples()
    for directory in ("python", "python/zh"):
        run_rows(directory)
        run_captures(directory)
        run_revisions(directory)
    run_refresh_edits()
