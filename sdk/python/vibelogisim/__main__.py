"""Terminal commands on top of the public document and experiment APIs."""
from __future__ import annotations

import argparse
import code
import json
import os
from pathlib import Path
import runpy
import sys

from . import Desktop, Project, SDKError, _guide


def _json_result(data, *, ok=True):
    # ASCII escapes keep redirected output valid even on a legacy Windows
    # code page. Existing top-level fields remain available to CLI clients.
    if not isinstance(data, dict):
        raise SDKError("无法读取命令结果，请检查 SDK 版本。", code="PROTOCOL")
    print(json.dumps({**data, "ok": ok}))


def _inspect(args):
    from ._transport import Pipe
    pipe = Pipe()
    try:
        result = pipe.request("outline", path=str(Path(args.file).resolve()),
                              circuit=args.circuit, json=args.json)
    finally:
        pipe.close()
    if args.json:
        _json_result(result)
    else:
        print(result, end="")


def _diff(args):
    from dataclasses import asdict
    def capture(path):
        with Project.open(path, trust_libraries=args.trust_libraries) as project:
            c = project.circuit(args.circuit) if args.circuit is not None else project.main
            return c.snapshot(other_definitions=True)

    before = capture(args.before)
    after = capture(args.after)
    change = before.diff(after)
    if args.json:
        def part(p):
            return {**asdict(p), "attributes": dict(p.attributes)}

        _json_result(dict(
            circuit=before.name, before=before.revision, after=after.revision,
            added=[part(p) for p in change.added], removed=[part(p) for p in change.removed],
            modified=[[part(a), part(b)] for a, b in change.modified],
            interfaces=change.interfaces, added_wires=change.added_wires,
            removed_wires=change.removed_wires, splits=change.splits, joins=change.joins,
            driver_changes=[asdict(item) for item in change.driver_changes],
            other_definitions=change.other_definitions, dependencies_changed=change.dependencies_changed,
        ))
        return
    print(f"{before.name}  元件 +{len(change.added)} -{len(change.removed)} "
          f"修改 {len(change.modified)}  接口变化 {len(change.interfaces)}")
    for symbol, parts in (("+", change.added), ("-", change.removed),
                          ("~", [b for _, b in change.modified])):
        for part in parts:
            print(f"  {symbol} {part.id}  {part.kind} {part.location}")
    for symbol, runs in (("+", change.added_wires), ("-", change.removed_wires)):
        for a, b in runs:
            print(f"  {symbol} 导线 {a} → {b}")
    print(f"原端口位分开 {len(change.splits)}  合并 {len(change.joins)}")
    def describe(bits):
        if bits and len(bits[0]) == 1:
            owner, end, _ = bits[0][0]
            if all(group == ((owner, end, i),) for i, group in enumerate(bits)):
                return f"{owner}[{end}]"
        return str(bits)

    for item in change.driver_changes:
        part, index = item.receiver
        print(f"  {part}[{index}] 驱动变化  {describe(item.before)} → {describe(item.after)}")
    if change.other_definitions:
        print("其他定义变化  " + "、".join(change.other_definitions))
    if change.dependencies_changed:
        print("工程依赖已改变")


def _open(args):
    """Launch a desktop on a file. This never pairs with an existing session."""
    app = args.app or os.environ.get("VIBE_SDK_APP")
    if not app or not Path(app).is_absolute() or not Path(app).is_file():
        raise ValueError("请使用桌面版随附的命令，或通过 --app 指定桌面程序的绝对路径。")
    path = Path(args.file).resolve(strict=True)
    if not path.is_file() or path.suffix.lower() != ".circ":
        raise ValueError("请选择一份 .circ 电路文件。")
    # Only inspect the file until the caller agrees to load dependencies.
    with Project.inspect(path) as drawing:
        if not args.trust_libraries and any(not d.startswith("#") for d in drawing.libraries.values()):
            raise ValueError("工程含外部库，打开时可能执行代码。确认来源后可加 --trust-libraries。")
    os.execv(app, [app, "--open-circuit", str(path)])


def _check(args):
    if args.cases is None:
        if args.before is not None or args.engine is not None or args.trust_libraries:
            raise SDKError("--before、--engine 和 --trust-libraries 仅用于核对 CASES.json。",
                           code="INVALID_REQUEST")
        with Project.open(args.file) as project:
            report = project.check(circuit=args.circuit)
        if args.json:
            print(json.dumps(report.to_dict()))
        else:
            print(f"静态检查  {len(report.circuits)} 张电路  {len(report.errors)} 个错误  {len(report.warnings)} 个警告")
            for d in report.diagnostics:
                level = "错误" if d.severity == "error" else "警告"
                where = f"{d.circuit}/{d.component}" if d.component else d.circuit
                if d.location is not None:
                    where += f" {d.location}"
                bits = f"  位 {', '.join(map(str, d.bits))}" if d.bits else ""
                print(f"  {level}  {d.code}  {where}  {d.message}{bits}")
        return 0 if report.ok else 1

    from .cases import CircuitTest, _cases
    from .vectors import _load_json
    data = _load_json(args.cases)
    name = args.circuit
    if isinstance(data, dict) and "circuit" in data:
        test = CircuitTest._parse(data)
        if name is not None and test.circuit != name:
            raise ValueError("用例指定的电路与 --circuit 不一致")
        name, cases = test.circuit, test.cases
    else:
        cases = _cases(data)

    def check(doc):
        with doc:
            return cases.check(doc.circuit(name) if name is not None else doc.main, engine=args.engine or "auto")

    def disk(path):
        return check(Project.open(path, trust_libraries=args.trust_libraries))

    before = disk(args.before) if args.before else None
    if args.live:
        report = check(Project.attach(args.file, window=args.window))
    else:
        report = disk(args.file)
    changes = before.compare(report) if before is not None else None
    ok = bool(report.total and report.passed == report.total and getattr(report, "completed", True)
              and not (changes and changes.incomparable))
    if args.json:
        result = report.to_dict()
        if changes is not None:
            result["before"] = before.to_dict()
            result["changes"] = changes.to_dict()
        if args.live:
            print(json.dumps(result, ensure_ascii=False))
        else:
            _json_result(result, ok=ok)
    else:
        source = ("未保存的工作区" if report.dirty else "工作区") if args.live else "文件"
        print(f"{source}  ·  {report.circuit}  ·  {report.engine or '未运行'}")
        if report.total:
            print(f"通过 {report.passed}/{report.total}  失败 {len(report.failed)}  未核对 {len(report.unavailable)}")
        else:
            print("只采样，没有提供预期值。")
        if changes is not None:
            print(f"修复 {len(changes.fixed)}  退步 {len(changes.regressed)}  不可比 {len(changes.incomparable)}")
            for group, label in [(changes.regressed, "退步"), (changes.fixed, "修复"),
                                 (changes.still_failed, "仍错"), (changes.incomparable, "不可比")]:
                for item in group:
                    reason = f"  {item.reason}" if item.reason else ""
                    previous = item.before if item.after and not item.reason else None
                    print(f"  {label}  {_describe(item.after or item.before, previous)}{reason}")
                    if label == "仍错":
                        for key, state in (("fixed_outputs", "修复"), ("regressed_outputs", "退步")):
                            if names := getattr(item, key, ()):
                                print(f"    {state}  {', '.join(names)}")
        else:
            for row in report.rows:
                if row.status != "passed":
                    print(f"  {_describe(row)}")
    return 0 if ok else 1


def _observed(row):
    if hasattr(row, "tick"):
        return row.value if row.value is not None else row.bits or row.error or "未采到"
    if row.error:
        return row.error
    # Expectations are unsigned. Keep unknown/error bits intact.
    return _values({name: int(bits, 2) if bits and set(bits) <= {"0", "1"} else bits
                    for name, bits in row.actual.items()})


def _values(values):
    return " ".join(f"{name}={value}" for name, value in values.items())


def _describe(row, previous=None):
    value = _observed(row)
    if previous is not None and _observed(previous) != value:
        value = f"{_observed(previous)} → {value}"
    if hasattr(row, "tick"):
        target = row.pin or f"{row.component}[{row.port}]"
        if row.driver is not None:
            target = f"{row.driver} 的驱动" + (f" {target}" if row.component else "")
        return f"第 {row.tick} 步  {target}  预期 {row.expected}  读到 {value}"
    return f"{_values(row.inputs)}  预期 {_values(row.expected)}  读到 {value}"


def _program(path, variables, argv):
    # Only a user-selected local script runs code. Never interpret a circuit as Python.
    path = Path(path).resolve(strict=True)
    if path.suffix != ".py" or not path.is_file():
        raise ValueError("请选择一个 .py 文件")
    sys.argv[:] = [str(path), *argv]
    sys.path.insert(0, str(path.parent))
    runpy.run_path(str(path), init_globals=variables, run_name="__main__")


def _connect(args):
    app = args.app or os.environ.get("VIBE_SDK_APP")
    if not app:
        raise ValueError("请使用窗口复制的连接命令，或通过 --app 指定桌面程序。")
    invitation = args.invitation
    args.invitation = None
    sys.argv[:] = [sys.argv[0]]
    print("请在发出邀请的窗口确认连接。", file=sys.stderr, flush=True)
    with Desktop.connect(app, invitation) as desk, desk.snapshot() as doc:
        variables = dict(doc=doc, desk=desk, Project=Project)
        if args.script and Path(args.script).suffix.lower() == ".json":
            from .cases import CircuitTest
            if args.args:
                raise ValueError("核对用例时只需提供一个 JSON 文件")
            test = CircuitTest.load(args.script)
            report = test.check(doc)
            print(f"{report.circuit}  通过 {report.passed}/{report.total}")
            if report.failed:
                doc.show(report)
                print("已把首个反例交回工作台。")
            if report.unavailable:
                print("部分用例无法核对，请检查输入输出和位宽。", file=sys.stderr)
            return 0 if report.total and report.passed == report.total else 1
        if args.script:
            _program(args.script, variables, args.args)
            return
        banner = (f"已连接  ·  {doc.main.name}  ·  {len(doc.circuits)} 张电路\n"
                  "doc.main.components 查看元件    doc.simulate() 独立实验\n"
                  "doc.show(元件或端口) 在窗口中定位    doc = desk.snapshot() 读取修改    exit() 断开")
        # The packaged launcher disables site initialization (-S).
        variables.update(quit=sys.exit, exit=sys.exit)
        code.interact(local=variables, banner=banner, exitmsg="连接已结束。")


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    flags = argv[:argv.index("--")] if "--" in argv else argv
    json_errors = bool(flags and flags[0] in ("inspect", "diff", "check") and "--json" in flags)

    class Parser(argparse.ArgumentParser):
        def error(self, message):
            if json_errors:
                raise SDKError(message, code="INVALID_REQUEST")
            super().error(message)

    parser = Parser(prog="vibelogisim", description="检查、仿真与编辑数字电路")
    commands = parser.add_subparsers(required=True)
    info = commands.add_parser("inspect", help="只读电路图和依赖，不加载外部库")
    info.add_argument("file", metavar="DESIGN.circ")
    info.add_argument("--circuit", help="列出这张电路的元件 ID、类型、坐标和标签")
    info.add_argument("--json", action="store_true")
    info.set_defaults(handler=_inspect)
    diff = commands.add_parser("diff", help="比较两份电路的元件、驱动和走线覆盖")
    diff.add_argument("before", metavar="BEFORE.circ")
    diff.add_argument("after", metavar="AFTER.circ")
    diff.add_argument("--circuit", help="比较同名定义，默认使用两份工程的主电路")
    diff.add_argument("--trust-libraries", action="store_true", help="允许加载两份工程引用的外部库，可能执行代码")
    diff.add_argument("--json", action="store_true")
    diff.set_defaults(handler=_diff)
    from .components import add_command
    add_command(commands)
    launch = commands.add_parser("open", help="启动桌面工作台并打开电路",
                                 description="用桌面应用打开文件。若工作台已打开，可直接在其中打开文件或通过外部连接接手。")
    launch.add_argument("file", metavar="DESIGN.circ")
    launch.add_argument("--app", help="已安装桌面程序的绝对路径")
    launch.add_argument("--trust-libraries", action="store_true", help="允许桌面加载工程引用的外部库")
    launch.set_defaults(handler=_open)
    check = commands.add_parser("check", help="静态检查接线，或用 JSON 用例核对输入输出和时序",
                                description="默认静态检查全部电路，不启动仿真。提供 CASES.json 时改为核对用例。"
                                            "退出码 0 通过，1 有错误、未全过或检查不完整，2 输入出错。")
    check.add_argument("file", metavar="DESIGN.circ")
    from .live import add_commands
    live = add_commands(commands).add_parser("check", help="用当前工作区的版本核对用例，包含未保存的修改")
    live.add_argument("--file", help="只匹配指定路径的工作区")
    live.add_argument("--window", help="live list 返回的窗口标识")
    for command in (check, live):
        command.add_argument("cases", metavar="CASES.json", nargs="?" if command is check else None,
                             help='向量如 [{"inputs":{"A":1},"expected":{"Y":0}}]，时序提供 ticks 与 watches')
        command.add_argument("--circuit", help=("仅静态检查指定定义。核对用例时默认使用用例中的电路或主电路"
                                                if command is check else "用例未指定电路时默认使用主电路"))
        command.add_argument("--engine", choices=["auto", "rust", "compatibility"])
        command.add_argument("--before", metavar="OLD.circ", help="与磁盘上的文件比较同一组输入")
        command.add_argument("--trust-libraries", action="store_true", help="允许加载磁盘文件的外部库，可能执行代码")
        command.add_argument("--json", action="store_true")
        command.set_defaults(handler=_check, live=command is live)
    connect = commands.add_parser("connect", help="用一次性邀请连接桌面")
    connect.add_argument("--app", help="已安装桌面应用的绝对路径")
    connect.add_argument("invitation", metavar="INVITATION")
    connect.add_argument("script", nargs="?", metavar="SCRIPT.py|TEST.json", help="运行可信脚本或核对具名用例，省略则进入 Python 交互环境")
    connect.add_argument("args", nargs=argparse.REMAINDER)
    connect.set_defaults(handler=_connect)
    guide = commands.add_parser("guide", help="查看本版开发文档和可运行的示例")
    guide.add_argument("topic", nargs="?", help="例如 Simulation.read、sequence 或 examples/repair")
    guide.add_argument("--json", action="store_true", help="列出本机路径，指定主题时附带正文")
    guide.set_defaults(handler=_guide.show)
    run = commands.add_parser("run", help="用本地开发库执行自己的 Python 脚本或随附示例")
    run.add_argument("--example", action="store_true", help="按名称运行随附示例，列表见 vibelogisim guide")
    run.add_argument("script", metavar="SCRIPT.py|NAME")
    run.add_argument("args", nargs=argparse.REMAINDER)
    run.set_defaults(handler=lambda args: _program(
        _guide.example(args.script) if args.example else args.script, {}, args.args))
    args = None
    try:
        args = parser.parse_args(argv)
        return args.handler(args)
    except (SDKError, OSError, ValueError) as exc:
        category = exc.code if isinstance(exc, SDKError) else "ERROR"
        if json_errors:
            _json_result({"error": {"code": category, "message": str(exc)}}, ok=False)
        elif getattr(args, "json", False):
            print(json.dumps({"error": {"code": category, "message": str(exc)}}, ensure_ascii=False))
        else:
            print(f"{category}  {exc}", file=sys.stderr)
        return 2
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
