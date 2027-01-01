"""Validate fixed memory screens locally and custom layers with the editor's parser."""
from pathlib import Path
import os
import re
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


def validate_vram_options(drawing):
    """Check the optional fields left after validating the fixed five-port layout.

    Keep the same placement, ID and relative asset rules as screenLayout.ts and
    studio/definition.ts. A memory screen has no layers or formulas to compile.
    """
    # Python's equality check against the fixed layout also accepts True as 1.
    if isinstance(drawing["version"], bool):
        raise SDKError("需要版本 1 的画面定义", code="DISPLAY")
    if "screenId" in drawing:
        identity = drawing["screenId"]
        if not isinstance(identity, str) or not re.fullmatch(r"[A-Za-z0-9-]{1,64}", identity):
            raise SDKError("屏幕标识无效", code="DISPLAY")
    if "screen" in drawing:
        screen = drawing["screen"]
        for field, low, high in (("x", -131070, 131070), ("y", -131070, 131070), ("extent", 40, 65535)):
            value = screen.get(field) if isinstance(screen, dict) else None
            if type(value) not in (int, float) or not low <= value <= high:
                raise SDKError(
                    '屏幕位置或大小无效。请使用 "screen": {"x": 70, "y": -160, "extent": 680}。'
                    'x 和 y 是左上角相对第一脚的偏移量，范围为 -131070 至 131070。'
                    'extent 是屏幕长边，范围为 40 至 65535。三者均用电路坐标。', code="DISPLAY")
    if "assets" in drawing:
        assets = drawing["assets"]
        if not isinstance(assets, dict):
            raise SDKError("素材需按名称列出", code="DISPLAY")
        for key, path in assets.items():
            if (key == "" or not isinstance(path, str) or re.search(r"[:\\\x00-\x1f]", path)
                    or any(part in ("", ".", "..") for part in path.split("/"))):
                raise SDKError(f"需要工程内相对路径 · {key}", code="DISPLAY")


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
        raise SDKError("创建或编辑自定义面板需要 Node.js 24。请安装后将 node 加入 PATH。", code="BACKEND")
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
