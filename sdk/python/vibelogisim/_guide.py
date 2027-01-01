"""The installed examples are trusted code. Never look for them in the caller's project."""
import json
from pathlib import Path
import sys

from .errors import SDKError


GUIDES = ("README", "projects", "api", "changes", "components", "construction", "partial", "reuse", "fragments",
          "peripherals", "events", "sequence", "timing", "continuity", "evidence", "export", "desktop")
EXAMPLES = {
    "rows": "按表先走时钟再写输入，第 1 步读到 0，预期 9 有意失败",
    "clock": "先写输入再走时钟，读到 9，同一拍复位后读到 0",
    "batch": "将同一份用例逐份用于多张电路，输出结果与首个反例",
    "inverter": "给已有反相器换两组输入",
    "repair": "搭好电路，再从磁盘接手并改接一个分支",
    "peripherals": "接按钮和鼠标，比较显示器输入与条件刷新后收到的值",
    "ram": "检查两个实例中 RAM 的实际写入和读回",
    "register_bank": "搭 32 路寄存器，只改第 17 路",
    "reuse": "跨文件复用定义，再分开一处嵌套实例",
    "handshake": "让接收器等待，检查 A、A、B 确实到达三次",
    "continuity": "找出总分没变但被改坏的输入组合",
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
        raise SDKError(f"未安装 {relative}，请核对本地开发库。", code="NOT_FOUND")
    return path


def example(topic):
    if topic not in EXAMPLES:
        raise ValueError("请从 vibelogisim guide 选择示例")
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
        raise ValueError("请用 vibelogisim guide 查看主题，或用 guide api 查类名和方法名")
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


def show(args):
    if args.topic is not None:
        section = None
        if args.topic in GUIDES:
            target = _file(args.topic + ".md")
        elif args.topic.startswith("examples/"):
            target = example(args.topic[9:])
        elif args.topic in EXAMPLES:
            target = example(args.topic.casefold())
        else:
            section = args.topic
            target = _file("api.md")
        content = target.read_text(encoding="utf-8")
        if section is not None:
            content = _section(content, section)
        if args.json:
            print(json.dumps(dict(path=str(target), content=content), ensure_ascii=False))
        else:
            print(content, end="")
        return
    docs = {}
    for name in GUIDES:
        path = _file(name + ".md")
        with path.open(encoding="utf-8") as f:
            docs[name] = dict(path=str(path), title=f.readline().lstrip("# ").strip())
    samples = {k: dict(path=str(example(k)), title=title) for k, title in EXAMPLES.items()}
    if args.json:
        print(json.dumps(dict(guides=docs, examples=samples), ensure_ascii=False))
        return
    print("按对象查阅  vibelogisim guide Simulation.read")
    print("按题查阅    vibelogisim guide sequence")
    for name, item in docs.items():
        print(f"  {name:18} {item['title']}")
    print("\n查看示例    vibelogisim guide examples/repair")
    print("运行示例    vibelogisim run --example repair")
    for name, item in samples.items():
        print(f"  {name:18} {item['title']}")
    print(f"\n{_directory()}")
