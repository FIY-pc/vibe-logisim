"""Generate and compare clocked workloads using one installed copy of Vibe Logisim."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import shutil
import signal
import subprocess
import sys
import time
from tempfile import TemporaryDirectory

from measurement import CASES, ENGINES, conditions, digest, schedule
from report import describe, verify, verify_trial


HERE = Path(__file__).resolve().parent
SIZES = {"cpu": 16, "cache": 32, "desktop": 8}


def cpu_model():
    if sys.platform.startswith("linux"):
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            key, _, name = line.partition(":")
            if key.strip() == "model name":
                return name.strip()
    if sys.platform == "darwin":
        return subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip()
    if sys.platform == "win32":
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    return platform.processor() or platform.machine()


def installation(folder):
    folder = folder.resolve()
    candidates = [
        ("resources/workbench", "vibe-logisim.exe" if os.name == "nt" else "vibe-logisim"),
        ("workbench", "vibe-logisim-app.exe"),
        ("Contents/Resources/workbench", "Contents/MacOS/vibe-logisim-app"),
        ("resources/workbench", "resources/vibe-logisim-app.exe"),
    ]
    for assets, binary in candidates:
        resources, app = folder / assets, folder / binary
        if app.is_file() and (resources / "sdk/python/vibe.py").is_file():
            return resources, app
    raise ValueError("Pass the extracted application directory containing the desktop executable and SDK")


def machine(resources, app, build):
    product = json.loads((resources / "product.json").read_text(encoding="utf-8"))
    runtime = product["logisim"]
    adapter = resources / "native/classes" / (runtime["sha256"] + ".jar")
    jar = resources / "native/Logisim-ITA.jar"
    if not adapter.is_file() or not jar.is_file() or digest(jar) != runtime["sha256"]:
        raise ValueError("This comparison needs the matching Logisim compatibility runtime and bridge")
    return dict(os=platform.system(), release=platform.release(), arch=platform.machine(),
                cpu=cpu_model(), python=platform.python_version(), build=build,
                allowed_cpus=sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else None,
                application_sha256=digest(app), bridge_sha256=digest(adapter),
                runtime=runtime["version"], runtime_sha256=runtime["sha256"], java=product["java"])


def environment(folder):
    # No workspace connection, saved preferences, or user-selected SDK override.
    keep = {"PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "COMSPEC", "PATHEXT",
            "LD_LIBRARY_PATH", "LANG", "LC_ALL", "PROCESSOR_ARCHITECTURE"}
    env = {k: v for k, v in os.environ.items() if k.upper() in keep}
    for key in ("HOME", "USERPROFILE", "TMPDIR", "TEMP", "TMP"):
        env[key] = str(folder)
    for key in ("XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
                "APPDATA", "LOCALAPPDATA", "VIBE_WORKBENCH_STATE", "VIBE_SDK_CACHE"):
        target = folder / key
        target.mkdir(mode=0o700)
        env[key] = str(target)
    env.update(VIBE_LOGISIM_NO_UPDATE_CHECK="1", JAVA_TOOL_OPTIONS=f'-Duser.home="{folder}"')
    return env


def stop_trial(process):
    if os.name == "posix":
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    elif process.poll() is None:
        # The launcher may still own a live desktop host and its Java process.
        try:
            killer = os.path.join(os.environ["SystemRoot"], "System32", "taskkill.exe")
            subprocess.run([killer, "/PID", str(process.pid), "/T", "/F"], timeout=10,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        except (KeyError, OSError, subprocess.SubprocessError):
            process.kill()
    process.wait()


def invoke(command, folder, env, timeout):
    with subprocess.Popen(command, cwd=folder, env=env, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, start_new_session=os.name == "posix") as process:
        try:
            out, err = process.communicate(timeout=timeout)
        except BaseException:
            stop_trial(process)
            raise
        if process.returncode:
            raise RuntimeError(err.decode("utf-8", "replace")[-8000:] or f"Exit {process.returncode}")
        return out


def desktop(app, folder, env, path, scale, engine, timeout):
    # A new X server, bus and application state for each run. No changes to the
    # user's actual engine preference. Read a result file to avoid bus chatter.
    env.update(PARENT_DISPLAY=os.environ.get("DISPLAY", ""), GDK_BACKEND="x11",
               GSETTINGS_BACKEND="memory", NO_AT_BRIDGE="0", GDK_SCALE="1",
               WEBKIT_DISABLE_DMABUF_RENDERER="1", LIBGL_ALWAYS_SOFTWARE="1")
    # On hybrid systems GLVND can still try a hardware driver during Xvfb
    # startup, even though this display has no GPU.
    mesa = next(Path("/usr/share/glvnd/egl_vendor.d").glob("*_mesa.json"), None)
    if mesa:
        env.update(__GLX_VENDOR_LIBRARY_NAME="mesa", __EGL_VENDOR_LIBRARY_FILENAMES=str(mesa))
    (folder / "isolated").touch()
    command = ["xvfb-run", "-a", "-e", "/dev/stderr", "-s", "-noreset -dpi 96 -screen 0 1440x960x24 -nolisten tcp",
               "dbus-run-session", "--", sys.executable, "-s", "-B", HERE / "desktop_linux.py",
               app, path, str(scale), engine]
    try:
        invoke(command, folder, env, timeout)
    except BaseException:
        if (folder / "failure.png").exists():
            shutil.copyfile(folder / "failure.png", path.parent / "failure.png")
        raise
    shutil.copyfile(folder / "final.png", path.parent / f"desktop-{engine}.png")
    return json.loads((folder / "trial.json").read_text(encoding="utf-8"))


def run(install, name, path, scale, engine, timeout, *, check=False):
    resources, app = install
    with TemporaryDirectory(prefix="vibe-measure-") as tmp:
        folder = Path(tmp).resolve()
        env = environment(folder)
        if name == "desktop" and not check:
            env["VIBE_WORKBENCH_RESOURCES"] = str(resources)
            return desktop(app, folder, env, path, scale, engine, timeout)
        command = [sys.executable, "-I", "-B", "-S", resources / "sdk/python/vibe.py",
                   "--app", app, "run", HERE / "headless.py", "check" if check else "trial",
                   name, path, str(scale), engine]
        return json.loads(invoke(command, folder, env, timeout))


def source_digests():
    return {file.relative_to(HERE).as_posix(): digest(file)
            for folder in (HERE, HERE / "workloads") for file in sorted(folder.glob("*.py"))}


def save(out, report, filename="results.json"):
    scratch = out / "partial.json"
    scratch.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    scratch.replace(out / filename)


def run_checked(install, name, path, case, row, timeout):
    engine = row["engine"]
    try:
        start = time.monotonic_ns()
        row.update(run(install, name, path, case["scale"], engine, timeout))
        row.update(total_ns=time.monotonic_ns() - start, **conditions("after"))
        verify_trial(name, case["scale"], engine, row)
        if case["sha256"] != digest(path):
            raise RuntimeError("Workload changed on disk")
    except BaseException as error:
        row["error"] = type(error).__name__
        raise


def execute(out, report, install, timeout):
    # The small trace checks every output word or selected RAM accesses. Keep
    # these probes away from timed runs. Both branches run on the same file.
    for name in report["plan"]:
        module = CASES[name]
        if module.__name__ in report["checks"]:
            continue
        path = out / ("check-" + name + ".circ")
        module.build(path, 1)
        checks = report["checks"][module.__name__] = {}
        for engine in ENGINES + ("auto",):
            print(f"Checking both inputs of {name} ({engine})", flush=True)
            checks[engine] = run(install, name, path, 1, engine, timeout, check=True)["checks"]
            save(out, report)

    for name, case in report["cases"].items():
        for pair, engine in schedule(report["pairs"]):
            label = f"pair {pair}/{report['pairs']}" if pair else "warm-up"
            print(f"{name} {label} {engine} ...", flush=True)
            path = out / (name + ".circ")
            row = dict(pair=pair, engine=engine, started=datetime.now(timezone.utc).isoformat(),
                       **conditions("before"))
            case["runs"].append(row)
            save(out, report)
            run_checked(install, name, path, case, row, timeout)
            print(f"  {row['elapsed_ns'] / 1e9:.3f} s", flush=True)
            if len(case["runs"]) == 2 and report["pairs"]:
                cost = sum(r["total_ns"] for r in case["runs"]) / 1e9
                print(f"  One pair with setup: {cost:.1f} s. Estimated {name} time remaining: "
                      f"{cost * report['pairs'] / 60:.1f} min", flush=True)
            save(out, report)
    report["finished"] = datetime.now(timezone.utc).isoformat()
    report["status"] = "complete"
    report["summary"] = verify(report, out)
    describe(report["summary"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, help="Extracted application or .app folder")
    parser.add_argument("--build", help="Version or revision of the supplied binary")
    parser.add_argument("--suite", choices=("all", "headless", *CASES), default="headless")
    parser.add_argument("--quick", action="store_true", help="Small correctness run with no score")
    parser.add_argument("--generate", action="store_true", help="Write only the example circuits")
    parser.add_argument("--scale", type=int, help="Override the repetition count for the selected workload(s)")
    parser.add_argument("--pairs", type=int, default=6, help="Even number of scored pairs, at least 6")
    parser.add_argument("--timeout", type=int, default=2400, help="Seconds per trial")
    parser.add_argument("--out", type=Path, help="New output directory")
    args = parser.parse_args()
    if sys.version_info < (3, 10):
        parser.error("Use Python 3.10 or later")
    if not args.generate and not args.app:
        parser.error("Use --app DIR or --generate")
    if args.pairs < 6 or args.pairs % 2:
        parser.error("--pairs must be even and at least 6")
    if args.timeout <= 0 or (args.scale is not None and args.scale <= 0):
        parser.error("Scale and timeout must be positive")
    names = {"all": tuple(CASES), "headless": ("cpu", "cache")}.get(args.suite, (args.suite,))
    plan = {k: args.scale or (1 if args.quick else SIZES[k]) for k in names}
    if not args.generate and "desktop" in plan:
        if sys.platform != "linux" or any(not shutil.which(cmd) for cmd in
                ("xvfb-run", "Xvfb", "xauth", "xdotool", "dbus-run-session")):
            parser.error("Desktop trials need Linux, Xvfb, xauth, xdotool and dbus-run-session")
        try:
            import gi
            gi.require_version("Atspi", "2.0")
            gi.require_version("Gdk", "3.0")
        except (ImportError, ValueError):
            parser.error("Desktop trials need PyGObject with AT-SPI 2 and GDK 3")
    now = datetime.now(timezone.utc)
    out = (args.out or HERE / "results" / now.strftime("%Y%m%d-%H%M%S")).resolve()
    if out.exists():
        parser.error(f"Output already exists: {out}")
    report = dict(status="running", started=now.isoformat(), pairs=0 if args.quick else args.pairs,
                  plan=plan, checks={}, cases={}, sources=source_digests())
    if not args.generate:
        install = installation(args.app)
        report["machine"] = machine(*install, args.build)
        m = report["machine"]
        print(f"{m['os']} {m['arch']} · {m['cpu']} · {args.build or m['application_sha256'][:12]} · {m['runtime']}")
    out.mkdir(parents=True)
    print(out, flush=True)
    for name, scale in plan.items():
        path = out / (name + ".circ")
        module = CASES[name]
        module.build(path, scale)
        target = module.expected(scale)
        report["cases"][name] = dict(scale=scale, sha256=digest(path), expected=target, runs=[])
        print(f"{name}: {target['ticks']:,} ticks, {path.name}", flush=True)
    if args.generate:
        return
    try:
        execute(out, report, install, args.timeout)
    except BaseException:
        report["status"] = "failed"
        raise
    finally:
        save(out, report)


if __name__ == "__main__":
    main()
