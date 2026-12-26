"""Install or remove the local Vibe Logisim skill without modifying Codex settings."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import uuid

HERE = Path(__file__).resolve().parent
NAME = "vibe-logisim"
FILES = ("SKILL.md", "agents/openai.yaml", "scripts/vibe.py")
RECORD = ".vibe-logisim.json"
CONNECTION = ".vibe-connection"


class SkillConflict(ValueError):
    pass


class OtherInstallation(SkillConflict):
    pass


def fingerprint(files):
    return {name: hashlib.sha256(data).hexdigest() for name, data in files.items()}


def verify(target):
    # Never replace somebody else's skill, local edits, symlinks or added files.
    error = f"已有同名目录或技能内容已修改，保留原文件。请检查 {target}"
    if target.resolve() != target or not target.is_dir():
        raise SkillConflict(error)
    expected = {*FILES, RECORD, "agents", "scripts"}
    marker = target / CONNECTION
    if os.path.lexists(marker):
        if (marker.resolve() != marker or not marker.is_file()
                or marker.stat().st_size != 36):
            raise SkillConflict(error)
        try:
            uuid.UUID(marker.read_text(encoding="ascii"))
        except ValueError:
            raise SkillConflict(error)
        expected.add(CONNECTION)
    for path in target.rglob("*"):
        name = path.relative_to(target).as_posix()
        if name not in expected or path.resolve() != path:
            raise SkillConflict(error)
        if not (path.is_dir() if name in {"agents", "scripts"} else path.is_file()):
            raise SkillConflict(error)
        expected.remove(name)
    if expected:
        raise SkillConflict(error)
    try:
        record = json.loads((target / RECORD).read_text(encoding="utf-8"))
        files = {name: (target / name).read_bytes() for name in FILES}
        if (isinstance(record["entry"], str) and Path(record["entry"]).is_absolute()
                and record["files"] == fingerprint(files)):
            return record
    except (OSError, KeyError, TypeError, ValueError):
        pass
    raise SkillConflict(error)


def install(directory, remove, status, connect=False, disconnect=False, switch_installation=False):
    parent = directory.expanduser().resolve()
    target = parent / NAME
    current = verify(target) if os.path.lexists(target) else None
    entry = HERE.parents[1] / "sdk" / "python" / "vibe.py"
    marker = target / CONNECTION
    granted = marker.read_bytes() if current is not None and marker.is_file() else None
    same = current is not None and Path(current["entry"]).resolve() == entry.resolve()
    # A second application may have connected after the UI checked the state.
    # Installing only the file tools must not disconnect that application either.
    if granted and not same and not status and not (connect and switch_installation):
        raise OtherInstallation("Codex 已连接到另一份安装。请在工作台中切换版本。")
    if remove or disconnect:
        if current is not None:
            if disconnect and not same:
                raise SkillConflict("另一份应用正在使用这个连接。")
            marker.unlink(missing_ok=True)
            for name in (*FILES, RECORD):
                (target / name).unlink()
            for name in ("agents", "scripts"):
                (target / name).rmdir()
            target.rmdir()
        return "missing", f"已移除技能 {target}"

    if not entry.is_file():
        raise ValueError("未找到桌面版附带的 Python 开发库，请检查安装目录。")
    source = HERE / "skills" / NAME
    files = {name: (source / name).read_bytes() for name in FILES}
    record = {"entry": str(entry), "files": fingerprint(files)}
    if current == record and (not connect or granted):
        return "installed", f"技能已安装 {target}"
    if status:
        if current is None:
            return "missing", "未安装"
        return "update", "可更新"

    parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=parent, prefix=".vibe-logisim-") as tmp:
        stage = Path(tmp) / "new"
        for name, data in files.items():
            dest = stage / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
        (stage / RECORD).write_text(json.dumps(record), encoding="utf-8")
        if granted and same:
            # Updating just the skill must keep existing references usable.
            (stage / CONNECTION).write_bytes(granted)
        elif connect:
            (stage / CONNECTION).write_text(str(uuid.uuid4()), encoding="ascii")
        backup = Path(tmp) / "old"
        if current is not None:
            # Never restore a grant that was revoked while staging the new files.
            active = marker.read_bytes() if marker.is_file() else None
            if active != granted or verify(target) != current:
                raise SkillConflict("集成文件已更改，请重试。")
            target.rename(backup)
        try:
            stage.rename(target)
        except OSError:
            if current is not None:
                backup.rename(target)
            raise
    return "installed", f"已安装 {target}\n在 Codex 中输入 @ 并选择 Vibe Logisim。"


def main():
    for stream in (sys.stdout, sys.stderr):
        if stream and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    cli = argparse.ArgumentParser(description="在 Codex 中使用本机 Vibe Logisim")
    cli.add_argument("--dest", type=Path, help="自定义技能父目录")
    action = cli.add_mutually_exclusive_group()
    action.add_argument("--remove", action="store_true", help="移除本程序安装的技能")
    action.add_argument("--status", action="store_true", help="只检查安装状态")
    action.add_argument("--connect", action="store_true", help=argparse.SUPPRESS)
    action.add_argument("--disconnect", action="store_true", help=argparse.SUPPRESS)
    cli.add_argument("--switch-installation", action="store_true", help=argparse.SUPPRESS)
    cli.add_argument("--machine", action="store_true", help=argparse.SUPPRESS)
    args = cli.parse_args()
    if args.switch_installation and not args.connect:
        cli.error("切换安装需要连接工作台。")
    if sys.version_info < (3, 10):
        if args.machine:
            print("python")
            return 2
        cli.error("请安装 Python 3.10 或更高版本。")
    home = os.environ.get("CODEX_HOME") or Path.home() / ".codex"
    try:
        state, message = install(args.dest or Path(home) / "skills", args.remove, args.status,
                                 args.connect, args.disconnect, args.switch_installation)
        print(state if args.machine else message)
    except (OSError, ValueError) as error:
        if not args.machine:
            cli.error(str(error))
        if isinstance(error, OtherInstallation):
            print("elsewhere")
        elif isinstance(error, SkillConflict):
            print("conflict")
        elif isinstance(error, PermissionError):
            print("permission")
        else:
            print("error")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
