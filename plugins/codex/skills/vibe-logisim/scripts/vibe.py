"""Forward from the installed skill to its own copy of the bundled CLI."""
import json
import os
from pathlib import Path
import runpy
import sys


def main():
    root = Path(__file__).resolve().parents[1]
    try:
        record = json.loads((root / ".vibe-logisim.json").read_text(encoding="utf-8"))
        entry = Path(record["entry"])
        if not entry.is_absolute() or not entry.is_file():
            raise ValueError
    except (KeyError, OSError, TypeError, ValueError):
        print("未找到配套的 Vibe Logisim。请从当前安装目录重新安装技能。", file=sys.stderr)
        return 2
    # Keep this invocation bound to the integration that started it. Revoking
    # the connection must never fall back to a separately enabled SDK window.
    marker = root / ".vibe-connection"
    os.environ["VIBE_WORKSPACE_CONNECTION"] = (
        marker.read_text(encoding="ascii") if marker.is_file() else "offline"
    )
    runpy.run_path(str(entry), run_name="__main__")


if __name__ == "__main__":
    raise SystemExit(main())
