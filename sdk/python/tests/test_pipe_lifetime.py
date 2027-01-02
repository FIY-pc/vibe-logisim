"""Transport lifetime with real child pipes and a deliberately forgetful peer."""
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
import signal
import subprocess
import sys
from tempfile import TemporaryDirectory
import threading
import unittest
from unittest.mock import patch

from vibelogisim import Client, Project, SDKError, _transport


# Recycle every identifier so even a late stop from the last file is observable.
_PEER = '''
import json, os, sys

name = None
for line in sys.stdin:
    req = json.loads(line)
    op = req["op"]
    if op in ("open", "new", "newFromCircuit", "attach", "inspect"):
        if name == "die-on-open":
            break
        name = os.path.basename(req.get("path", op))
        if name == "missing":
            print(json.dumps({"sdkVersion": req.get("sdkVersion"), "error": {"code": "BACKEND", "message": "missing file"}}))
            continue
        view = dict(id="1", revision="same", dependencies="none", path=name, main="main",
                    libraries=[], circuits=[dict(name="main", components=[], wires=[])])
        if op == "attach":
            view["document"] = "D"
        if name == "bad-view":
            del view["dependencies"]
        result = view
    elif op == "windows":
        result = [dict(window="W", document="D", revision="same", path=None)]
    elif op == "fork":
        result = dict(id="draft", view=view)
    elif op == "release":
        if name == "old":
            print(json.dumps({"error": {"code": "UNKNOWN", "message": "old"}}))
            continue
        if name == "stall":
            sys.stdin.readline()
            break
        if name == "garbage":
            print("bad")
            continue
        result = {"refuse": False, "number": 1}.get(name, True)
    elif op in ("source", "draftSource"):
        result = name
    elif op == "set":
        error = dict(code="INPUT", message="unknown input")
        print(json.dumps({"sdkVersion": req["sdkVersion"], "error": error}))
        continue
    elif op == "stop":
        ticks = None
        result = True
    elif op in ("start", "tick"):
        ticks = 0 if op == "start" else ticks + req["count"]
        result = dict(run="1", revision="same", engine="rust", clocked=False, ticks=ticks, signals={})
    else:
        raise AssertionError(op)
    print(json.dumps({"sdkVersion": req.get("sdkVersion"), "result": result}))
'''


class FileLifetime(unittest.TestCase):
    def setUp(self):
        _transport._drain()
        self.processes = []
        spawn = subprocess.Popen

        def launch(command, **kwargs):
            proc = spawn([sys.executable, "-u", "-c", _PEER], **kwargs)
            self.processes.append(proc)
            return proc

        env = patch.dict(os.environ, VIBE_SDK_BIN=sys.executable, VIBE_SDK_APP="")
        env.start()
        self.addCleanup(env.stop)
        child = patch.object(subprocess, "Popen", launch)
        child.start()
        self.addCleanup(child.stop)
        self.addCleanup(_transport._drain)

    def test_closed_project_draft_and_simulation_never_route_to_next_file(self):
        with Project.open("first") as first:
            proc = first._pipe.proc
            draft = first.edit()
            sheet = draft.main
            old = draft.simulate()
        with Project.open("second") as second, second.simulate() as run:
            self.assertIs(second._pipe.proc, proc)
            self.assertEqual(second.source(), "second")
            for action in (first.source, draft.source, old.tick, lambda: first.main,
                           lambda: draft.main, lambda: sheet.components):
                with self.assertRaises(SDKError) as failure:
                    action()
                self.assertEqual(failure.exception.code, "CLOSED")
            first.close()
            draft.close()
            old.close()
            self.assertEqual(run.tick().ticks, 1)
        with Project.new() as blank:
            self.assertIs(blank._pipe.proc, proc)
        with Project.new_from_circuit("copy") as copy:
            self.assertIs(copy._pipe.proc, proc)
        _transport._drain()
        self.assertEqual(proc.returncode, 0)

    def test_nested_and_parallel_projects_have_exclusive_processes(self):
        with Project.open("outer") as outer:
            with Project.open("inner") as inner:
                self.assertIsNot(outer._pipe.proc, inner._pipe.proc)
                self.assertEqual(outer.source(), "outer")
        barrier = threading.Barrier(3, timeout=5)

        def work(name):
            with Project.open(name) as project:
                barrier.wait()
                self.assertEqual(project.source(), name)
                return project._pipe.proc.pid

        with ThreadPoolExecutor(max_workers=3) as pool:
            self.assertEqual(len(set(pool.map(work, "abc"))), 3)
        self.assertEqual(sum(p.poll() is None for p in self.processes), 1)

    def test_attach_inspect_and_trusted_open_do_not_borrow_or_replace_idle_file(self):
        with Project.open("before") as p:
            proc = p._pipe.proc
        for project in (lambda: Project.open("library", trust_libraries=True),
                        lambda: Project.new_from_circuit("library", trust_libraries=True),
                        Project.attach, lambda: Project.inspect("drawing")):
            with project():
                self.assertIsNot(self.processes[-1], proc)
            self.assertEqual(self.processes[-1].returncode, 0)
        with Project.open("after") as p:
            self.assertIs(p._pipe.proc, proc)

    def test_client_releases_only_its_own_children_even_on_exception(self):
        with Project.open("file") as p:
            with self.assertRaisesRegex(RuntimeError, "interrupted"), Client() as client:
                self.assertEqual(len(self.processes), 1)
                self.assertEqual(client.windows(), [dict(window="W", document="D", revision="same", path=None)])
                a, b = client.attach(), client.attach()
                self.assertEqual(client.windows(), [dict(window="W", document="D", revision="same", path=None)])
                self.assertEqual(len(self.processes), 4)
                with a.simulate() as first, b.simulate() as second:
                    self.assertEqual(first.tick(2).ticks, 2)
                    self.assertEqual(second.tick().ticks, 1)
                    a.close()
                    self.assertEqual(second.tick().ticks, 2)
                draft = b.edit()
                raise RuntimeError("interrupted")
            self.assertTrue(all(proc.returncode == 0 for proc in self.processes[1:]))
            self.assertEqual(p.source(), "file")
            with self.assertRaises(SDKError) as error:
                draft.source()
            self.assertEqual(error.exception.code, "CLOSED")
            draft.close()

    def test_release_requires_exact_true_and_must_not_hang(self):
        with patch.object(_transport, "_RELEASE_TIMEOUT", 0.3):
            for name in ("old", "refuse", "number", "garbage", "stall"):
                with self.subTest(name=name), Project.open(name) as p:
                    proc = p._pipe.proc
                self.assertIsNotNone(proc.returncode)

    def test_open_rejection_is_never_replayed_or_released(self):
        for name, code in (("missing", "BACKEND"), ("bad-view", "PROTOCOL")):
            with Project.open("first") as p:
                proc = p._pipe.proc
            count = len(self.processes)
            with self.assertRaises(SDKError) as failure:
                Project.open(name)
            self.assertEqual(failure.exception.code, code)
            self.assertEqual(len(self.processes), count)
            self.assertIsNotNone(proc.returncode)

    def test_interrupted_reply_cannot_reach_the_next_request_or_release(self):
        with Project.new() as p, p.simulate() as run:
            proc = p._pipe.proc

            def interrupt():
                # The tick was accepted and its complete reply is still unread.
                self.assertTrue(proc.stdout.buffer.peek(1))
                raise KeyboardInterrupt

            with patch.object(proc.stdout, "readline", interrupt), self.assertRaises(KeyboardInterrupt):
                run.tick(3)
            with self.assertRaises(SDKError) as failure:
                run.tick(7)  # Both frames have the same shape.
            self.assertEqual(failure.exception.code, "CLOSED")
            self.assertIsNotNone(proc.returncode)
        with Project.open("next") as other:
            self.assertIsNot(other._pipe.proc, proc)
            self.assertEqual(other.source(), "next")

    def test_backend_rejection_keeps_the_pipe_in_sync(self):
        with Project.new() as p, p.simulate() as run:
            proc = p._pipe.proc
            with self.assertRaises(SDKError) as failure:
                run.set(unknown=1)
            self.assertEqual(failure.exception.code, "INPUT")
            self.assertEqual(run.tick().ticks, 1)
            self.assertIs(p._pipe.proc, proc)

    def test_recovery_only_when_a_borrowed_process_dies_on_or_before_open(self):
        with Project.open("first") as p:
            proc = p._pipe.proc
        proc.kill()
        proc.wait(timeout=3)
        with Project.open("die-on-open"):
            pass
        with Project.open("valid") as p:
            self.assertEqual(p.source(), "valid")
            p._pipe.proc.kill()
            with self.assertRaises(SDKError) as failure:
                p.source()
            self.assertEqual(failure.exception.code, "BACKEND")
            self.assertTrue(p._pipe.closed)
        self.assertEqual(len(self.processes), 3)

    def test_environment_working_directory_and_replaced_binary(self):
        with TemporaryDirectory() as tmp:
            exe = Path(tmp) / "sdk"
            exe.write_bytes(b"old")
            os.environ["VIBE_SDK_BIN"] = str(exe)
            with Project.open("first"):
                pass
            exe.write_bytes(b"new binary")
            with Project.open("second"):
                pass
            os.environ["VIBE_WORKBENCH_RESOURCES"] = tmp
            with Project.open("other-resources"):
                pass
            cwd = os.getcwd()
            try:
                os.chdir(tmp)
                with Project.open("relative"):
                    pass
            finally:
                os.chdir(cwd)
            self.assertEqual(len(self.processes), 4)
            _transport._drain()

    @unittest.skipUnless(os.name == "posix", "requires directory symlinks")
    def test_resource_symlink_can_change_without_an_environment_change(self):
        with TemporaryDirectory() as tmp:
            link = Path(tmp) / "current"
            os.environ["VIBE_WORKBENCH_RESOURCES"] = str(link)
            for name in ("first", "second"):
                path = Path(tmp) / name
                path.mkdir()
                link.symlink_to(path)
                with Project.open("file"):
                    pass
                link.unlink()
            self.assertEqual(len(self.processes), 2)

    @unittest.skipUnless(hasattr(os, "fork"), "requires fork")
    def test_fork_cannot_claim_parent_process_or_block_on_inherited_locks(self):
        with Project.open("active") as active:
            with Project.open("idle") as p:
                idle = p._pipe.proc
            with active._pipe.lock, _transport._idle_lock:
                pid = os.fork()
                if not pid:
                    signal.alarm(5)
                    try:
                        self.assertTrue(active._pipe.proc.stdin.closed and idle.stdin.closed)
                        with self.assertRaises(SDKError):
                            active.source()
                        active.close()
                        with Project.open("child") as child:
                            self.assertIsNot(child._pipe.proc, idle)
                        _transport._drain()
                    except BaseException:
                        os._exit(1)
                    os._exit(0)
                self.assertEqual(os.waitpid(pid, 0)[1], 0)
            self.assertEqual(active.source(), "active")
            with Project.open("again") as p:
                self.assertIs(p._pipe.proc, idle)
