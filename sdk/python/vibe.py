"""Launch the desktop's Python API without importing from the current directory."""
import os
from pathlib import Path
import sys


def main():
    if sys.version_info < (3, 10):
        raise SystemExit("Use Python 3.10 or later.")
    # Keep a writable, signed app intact even when called without -B.
    sys.dont_write_bytecode = True
    # Pipes and files on Windows may otherwise default to an ANSI code page.
    for stream in (sys.stdout, sys.stderr):
        if stream and not stream.isatty():
            stream.reconfigure(encoding="utf-8")
    here = Path(__file__).resolve().parent
    resources = here.parents[1]
    sys.path.insert(0, str(here))
    from vibelogisim._transport import bundled_host
    from vibelogisim import SDKError

    app = None
    if sys.argv[1:2] == ["--app"]:
        if len(sys.argv) < 3 or not Path(sys.argv[2]).is_absolute():
            raise SystemExit("Specify the absolute path to the desktop executable.")
        app = Path(sys.argv[2])
        del sys.argv[1:3]
    else:
        try:
            bundled = bundled_host()
        except SDKError as exc:
            raise SystemExit(str(exc)) from None
        if bundled:
            app, resources = bundled
    if app is not None:
        if not app.is_file():
            raise SystemExit("Desktop executable not found. Keep the installation or extracted folder intact.")
        os.environ["VIBE_SDK_APP"] = str(app)
        os.environ["VIBE_WORKBENCH_RESOURCES"] = str(resources)
    from vibelogisim.__main__ import main as cli
    return cli()


if __name__ == "__main__":
    raise SystemExit(main())
