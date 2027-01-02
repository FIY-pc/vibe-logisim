"""Private, single-owner pipe to the document and simulation runtimes."""
import atexit
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import weakref

from .errors import SDKError
from ._contract import OPERATIONS, RESULTS, VERSION, Operation


def packaged_app(resources):
    """Locate the host that owns these resources after extraction or installation."""
    parent = resources.parent
    if sys.platform == "win32":
        if parent.name == "resources" and not (parent / "vibe-logisim-app.exe").is_file():
            return parent.parent / "vibe-logisim.exe"
        return parent / "vibe-logisim-app.exe"
    if sys.platform == "darwin":
        return parent.parent / "MacOS/vibe-logisim-app"
    if parent.name == "resources":
        return parent.parent / "vibe-logisim"
    return parent.parent.parent / "bin/vibe-logisim-app"


def bundled_host():
    """Resolve only the application next to the imported SDK, never the caller's project."""
    package = Path(__file__).resolve().parents[1]
    if package.name != "python" or package.parent.name != "sdk":
        return None
    resources = package.parents[1]
    if not (resources / "product.json").is_file():
        if (package / "display").is_dir():
            raise SDKError("The desktop resource manifest is missing. Check the installation directory.",
                           code="BACKEND")
        return None
    app = packaged_app(resources)
    if not app.is_file():
        raise SDKError("Could not find the matching desktop app. Keep the installation or extracted directory intact.",
                       code="BACKEND")
    return app, resources


def _backend(env, desktop):
    app = env.get("VIBE_SDK_APP")
    if not app and not env.get("VIBE_SDK_BIN") and (bundled := bundled_host()):
        app = str(bundled[0])
        env["VIBE_WORKBENCH_RESOURCES"] = str(bundled[1])
    if desktop:
        return [app or str(executable()), "--workspace-stdio"]
    return [app, "--sdk-stdio"] if app else [str(executable())]


def executable():
    if override := os.getenv("VIBE_SDK_BIN"):
        return Path(override).resolve()
    name = "vibe-sdk.exe" if os.name == "nt" else "vibe-sdk"
    package = Path(__file__).resolve().parent
    embedded = package / "bin" / name
    if embedded.is_file():
        return embedded
    if (package / "bin").is_dir() or (package / "_docs").is_dir():
        raise SDKError("The packaged vibe-sdk executable is missing. Reinstall vibelogisim.", code="BACKEND")
    if package.parent.name == "python" and package.parent.parent.name == "sdk":
        for profile in ("debug", "release"):
            path = package.parents[2] / "target" / profile / name
            if path.is_file():
                return path
    local = Path(sys.prefix) / ("Scripts" if os.name == "nt" else "bin") / name
    if local.is_file():
        return local
    if binary := shutil.which(name):
        return binary
    raise SDKError("Could not find vibe-sdk. Build it and set VIBE_SDK_BIN to its path.", code="BACKEND")


# Keep at most one released file backend. Never share a Pipe: drafts and
# simulations retain that object even after their owning project has closed.
_idle = None
_idle_lock = threading.Lock()
_RELEASE_TIMEOUT = 3
_children: "weakref.WeakSet[subprocess.Popen[str]]" = weakref.WeakSet()


def _swap_idle(item=None):
    global _idle
    with _idle_lock:
        old, _idle = _idle, item
        return old


def _shutdown(proc, *, drain=False):
    if drain:
        # Allow an in-flight reply to finish without breaking the writer's pipe.
        # Never interpret its bytes as a release acknowledgement.
        try:
            proc.communicate(timeout=_RELEASE_TIMEOUT)
            return
        except (OSError, ValueError, subprocess.TimeoutExpired):
            proc.kill()
    try:
        proc.stdin.close()
    except OSError:
        pass  # The backend may already have stopped reading.
    proc.stdout.close()
    try:
        proc.wait(timeout=8)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait(timeout=8)


@atexit.register
def _drain():
    if idle := _swap_idle():
        _shutdown(idle[1])


def _after_fork():
    global _idle, _idle_lock
    _idle_lock = threading.Lock()
    # Do not flush pending data or touch buffered locks from other threads.
    # A long-lived fork must not hold the parent's backend open after EOF.
    for proc in _children:
        proc.stdin.buffer.raw.close()
        proc.stdout.buffer.raw.close()
        proc.poll()  # The subprocess is no longer a child of this interpreter.
    _children.clear()
    _idle = None


if hasattr(os, "register_at_fork"):
    os.register_at_fork(after_in_child=_after_fork)


def _identity(command, env, cwd):
    # Include inherited runtime choices without retaining their values.
    environment = sha256(json.dumps(env, sort_keys=True).encode()).digest()
    exe = Path(shutil.which(command[0]) or command[0]).resolve()
    stat = exe.stat()
    resources = env.get("VIBE_WORKBENCH_RESOURCES")
    root = Path(resources).resolve() if resources else None
    return (tuple(command), cwd, environment, root, exe, stat.st_dev, stat.st_ino,
            stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)


def _reply(op, data):
    kind = OPERATIONS[op]["result"]
    if kind == "commit":
        if isinstance(data, dict) and data.get("detached") is True and isinstance(data.get("receipt"), dict):
            return data
        kind = "document"
    if kind in RESULTS or kind == "object":
        valid = isinstance(data, dict) and all(k in data for k in RESULTS.get(kind, ()))
    elif kind == "array":
        valid = isinstance(data, list)
    elif kind == "string":
        valid = isinstance(data, str)
    elif kind == "outline":
        valid = isinstance(data, (dict, str))
    elif kind == "stopped":
        valid = data is True or (isinstance(data, dict) and data.get("stopped") is True)
    else:
        valid = kind == "null" and data is None
    if not valid:
        raise ValueError("invalid reply for " + op)
    return data


def _exchange(proc, data, *, versioned=True):
    proc.stdin.write(data + "\n")
    proc.stdin.flush()
    line = proc.stdout.readline()
    if not line:
        raise BrokenPipeError("no backend reply")
    reply = json.loads(line)
    if isinstance(reply, dict):
        if versioned and (type(reply.get("sdkVersion")) is not int or reply["sdkVersion"] != VERSION):
            raise ValueError("incompatible service version")
        if "error" in reply and "result" not in reply:
            error = reply["error"]
            if isinstance(error, dict) and isinstance(error.get("message"), str) and isinstance(error.get("code"), str):
                raise SDKError(error["message"], code=error["code"])
        elif "result" in reply and "error" not in reply:
            return reply["result"]
    raise ValueError("invalid backend reply")


def _released(proc):
    # Closing must still finish if the peer cannot acknowledge release.
    timer = threading.Timer(_RELEASE_TIMEOUT, proc.kill)
    timer.daemon = True
    try:
        timer.start()
    except RuntimeError:  # Interpreter shutdown.
        return False
    try:
        return _exchange(proc, '{"op":"release"}', versioned=False) is True
    except (SDKError, OSError, ValueError):
        return False
    finally:
        timer.cancel()
        timer.join()


class Pipe:
    def __init__(self, *, desktop=False, reuse=False):
        self.lock = threading.Lock()
        self._pid = os.getpid()
        self._key = None
        self._borrowed = False
        self._start(desktop=desktop, reuse=reuse)

    def _start(self, *, desktop=False, reuse=False, fresh=False):
        try:
            env = os.environ.copy()
            command = _backend(env, desktop)
            cwd = os.getcwd()
            if not desktop and reuse:
                self._key = _identity(command, env, cwd)
                if not fresh and (idle := _swap_idle()):
                    key, proc = idle
                    if key == self._key and proc.poll() is None:
                        self.proc = proc
                        self._borrowed = True
                        return
                    _shutdown(proc)
            self.proc = subprocess.Popen(
                command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                encoding="utf-8", text=True, env=env, cwd=cwd,
            )
            _children.add(self.proc)
        except OSError as e:
            raise SDKError(str(e), code="BACKEND") from e

    @property
    def closed(self):
        return os.getpid() != self._pid or self.proc is None

    def request(self, op: Operation, **kwargs):
        if self.closed:  # An inherited lock could be held by a vanished thread.
            raise SDKError("The project is closed.", code="CLOSED")
        if op not in OPERATIONS or not all(key in kwargs for key in OPERATIONS[op]["required"]):
            raise SDKError(f"Incomplete SDK request for {op}.", code="INVALID_REQUEST")
        data = json.dumps(dict(op=op, sdkVersion=VERSION, **kwargs), ensure_ascii=False, allow_nan=False)
        with self.lock:
            if self.closed:
                raise SDKError("The project is closed.", code="CLOSED")
            try:
                if self._borrowed:
                    self._borrowed = False
                    # Retry only the initial open after an idle peer died.
                    # Never replay a live operation or a backend rejection.
                    try:
                        return _reply(op, _exchange(self.proc, data))
                    except OSError:
                        _shutdown(self.proc)
                        self._start(reuse=True, fresh=True)
                return _reply(op, _exchange(self.proc, data))
            except SDKError:
                raise
            except BaseException as e:
                # Replies have no request IDs. After an interrupted exchange,
                # even another call on this same pipe could consume a stale reply.
                self._key = None
                proc, self.proc = self.proc, None
                _shutdown(proc, drain=True)
                if isinstance(e, ValueError):
                    raise SDKError("Could not read the circuit service response.", code="PROTOCOL") from e
                if isinstance(e, OSError):
                    raise SDKError("Lost communication with the SDK process.", code="BACKEND") from e
                raise

    def close(self, *, discard=False):
        if self.closed:
            return
        with self.lock:
            proc, self.proc = self.proc, None
        if proc is None:
            return
        try:
            if not discard and self._key is not None and _released(proc):
                old = _swap_idle((self._key, proc))
                proc = old[1] if old else None
        finally:
            if proc is not None:
                _shutdown(proc)
