"""The installed examples are trusted code. Never look for them in the caller's project."""
import json
from pathlib import Path
import sys

from .errors import SDKError


TOPICS = (
    "projects", "agent", "construction", "changes", "partial", "reuse", "fragments", "components",
    "sequence", "timing", "events", "continuity", "evidence", "peripherals", "export", "desktop",
)
GUIDES = ("README", *TOPICS, "api")
EXAMPLES = {
    "inverter": ("Try both inputs on an inverter", "测试反相器的两种输入"),
    "rows": ("Tick first and see why the register still reads 0", "先走时钟，观察寄存器为何仍为 0"),
    "clock": ("Set the input first, then reset in the same tick", "先设输入再走时钟，随后在同一拍复位"),
    "repair": ("Reopen a file and reconnect one branch", "重开电路并改接一条支路"),
    "reuse": ("Reuse a circuit and customize one nested instance", "跨文件复用电路，单独修改一个嵌套实例"),
    "register_bank": ("Build a register bank and change one register", "搭建寄存器组并修改其中一路"),
    "ram": ("Read and write two independent RAM instances", "分别读写两个 RAM 实例"),
    "peripherals": ("Test buttons, mouse input and panel refresh", "测试按钮、鼠标输入和面板刷新"),
    "handshake": ("Check three transfers while the receiver waits", "检查接收端等待期间的三次传输"),
    "continuity": ("Find a regression hidden by an unchanged score", "找出总分不变时退步的用例"),
    "batch": ("Run one test suite on several circuits", "用同一份用例核对多张电路"),
}


def _directory():
    package = Path(__file__).resolve().parent
    if (package / "_docs").is_dir():
        return package / "_docs/sdk/python"
    base = package.parent
    if base.name == "python" and base.parent.name == "sdk":
        return base
    return Path(sys.prefix) / "share" / "vibelogisim" / "sdk" / "python"


def _file(relative):
    base = _directory().resolve()
    path = base / relative
    if not path.is_file() or path.resolve() != path:
        raise SDKError(f"Missing installed file {relative}. Reinstall vibelogisim.", code="NOT_FOUND")
    return path


def example(topic):
    if topic not in EXAMPLES:
        raise ValueError("Unknown example. Run vibelogisim guide to list the examples.")
    return _file(f"examples/{topic}.py")


def _section(content, name):
    """Select one class or member from the packaged reference, never a user path."""
    lines = content.splitlines()
    headings = []
    exact = []
    short = []
    wanted = name.casefold()
    module = ""
    for i, line in enumerate(lines):
        mark, _, title = line.partition(" ")
        if mark not in ("##", "###"):
            continue
        heading = (i, mark, title)
        headings.append(heading)
        if mark == "##":
            # Disambiguated classes have headings like sequence.Report.
            module = title.rpartition(".")[0]
        if title.casefold() == wanted:
            exact.append(heading)
        elif module and title.removeprefix(module + ".").casefold() == wanted:
            short.append(heading)
    matches = exact or short
    if not matches:
        raise ValueError("Unknown topic. Run vibelogisim guide to list topics or vibelogisim guide api to find API names.")
    sections = []
    for start, level, title in matches:
        end = next((i for i, mark, _ in headings if i > start and len(mark) <= len(level)), len(lines))
        if len(matches) > 1 and level == "##":
            members = [(i, label) for i, mark, label in headings if start < i < end and mark == "###"]
            if members:
                summary = "\n".join(lines[start:members[0][0]]).rstrip()
                fields = ", ".join(label.removeprefix(title + ".") for _, label in members)
                sections.append(f"{summary}\n\n{fields}\n\nvibelogisim guide {title}")
                continue
        sections.append("\n".join(lines[start:end]).rstrip())
    return "\n\n".join(sections) + "\n"


def _guide_file(name, lang):
    # Resolve only registered topics. API entries and example sources are shared.
    if lang == "zh":
        if name in TOPICS:
            return _file(f"zh/{name}.md")
        if name == "README" and (_directory() / "README.zh.md").is_file():
            return _file("README.zh.md")
    return _file(name + ".md")


def show(args):
    topic = args.topic
    chinese = args.lang == "zh"
    if topic is not None:
        section = None
        if topic in GUIDES:
            target = _guide_file(topic, args.lang)
        elif topic.startswith("examples/"):
            target = example(topic[9:])
        elif topic in EXAMPLES:
            target = example(topic)
        else:
            target = _file("api.md")
            section = topic
        content = target.read_text(encoding="utf-8")
        if section is not None:
            content = _section(content, section)
        if args.json:
            print(json.dumps(dict(path=str(target), content=content)))
        else:
            print(content, end="")
        return

    docs = {}
    for name in GUIDES:
        path = _guide_file(name, args.lang)
        with path.open(encoding="utf-8") as f:
            docs[name] = dict(path=str(path), title=f.readline().lstrip("# ").strip())
    samples = {k: dict(path=str(example(k)), title=labels[1 if chinese else 0]) for k, labels in EXAMPLES.items()}
    if args.json:
        print(json.dumps(dict(guides=docs, examples=samples)))
        return

    if chinese:
        print("中文指南    vibelogisim guide projects --lang zh")
        print("英文 API    vibelogisim guide Simulation.read")
    else:
        print("Read a guide   vibelogisim guide projects")
        print("Find a method  vibelogisim guide Simulation.read")
        print("Chinese        vibelogisim guide --lang zh")
    print("\n指南" if chinese else "\nGuides")
    for name, item in docs.items():
        print(f"  {name:16} {item['title']}")
    print("\n示例" if chinese else "\nExamples")
    print("  vibelogisim guide examples/inverter")
    print("  vibelogisim run --example inverter\n")
    for name, item in samples.items():
        print(f"  {name:16} {item['title']}")
    print(f"\n{_directory()}")
