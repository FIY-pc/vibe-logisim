"""Check drawings with the editor's own parser, including its formula language."""
from pathlib import Path
import os
import shutil
import subprocess
import sys

from .errors import SDKError


_VALIDATE = """
import { parseDisplay } from "./studio/definition.ts";
import { readFileSync } from "node:fs";
try {
  parseDisplay(readFileSync(0, "utf8"));
} catch (error) {
  process.stdout.write(error.message);
  process.exitCode = 2;
}
"""


def validate(text):
    package = Path(__file__).resolve().parent
    executable = None
    if package.parent.name == "python" and package.parent.parent.name == "sdk":
        root = package.parents[2]
        display = package.parent / "display"
        if display.is_dir() or (root / "product.json").is_file():
            executable = root / "runtimes/node" / ("node.exe" if os.name == "nt" else "node")
        else:
            display = root / "apps/workbench/src/display"
    elif (package / "bin").is_dir():
        display = package / "display"
    else:
        display = Path(sys.prefix) / "share/vibelogisim/display"
    if not (display / "studio/definition.ts").is_file():
        raise SDKError("缺少显示器画面校验器，请用配套安装脚本安装 SDK", code="BACKEND")
    if executable is not None and not executable.is_file():
        raise SDKError("桌面程序缺少内置 Node.js，请检查安装目录", code="BACKEND")
    if executable is None:
        executable = shutil.which("node")
    if not executable:
        raise SDKError("编辑显示器画面需要 Node.js 24", code="BACKEND")
    # Neither the selected project directory nor its data are executable.
    try:
        run = subprocess.run([executable, "--input-type=module", "-e", _VALIDATE],
                             input=text, cwd=display, text=True, encoding="utf-8",
                             capture_output=True, timeout=15)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise SDKError("无法运行显示器画面校验器", code="BACKEND") from exc
    if run.returncode == 2 and run.stdout:
        raise SDKError(run.stdout, code="DISPLAY")
    if run.returncode:
        raise SDKError("无法加载显示器画面校验器，请检查 Node.js 24 和 SDK 安装", code="BACKEND")
