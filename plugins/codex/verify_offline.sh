#!/bin/bash
# Linux portable package and installed Codex CLI, with no agent turn or network.
set -euo pipefail
app=$(realpath "${1:?Provide the root directory of a Linux portable package}")
resources="$app/resources/workbench"
skill="${2:-$resources/plugins/codex}"
stage="/opt/Vibe Logisim"
bundle="$stage/resources/workbench"
exec bwrap --die-with-parent --new-session --unshare-net --unshare-pid \
    --ro-bind /usr /usr --ro-bind /etc /etc --ro-bind /bin /bin \
    --ro-bind /lib /lib --ro-bind-try /lib64 /lib64 --proc /proc --dev /dev \
    --ro-bind "$(realpath "$(command -v codex)")" /tools/codex \
    --ro-bind "$app/vibe-logisim" "$stage/vibe-logisim" \
    --ro-bind "$resources/sdk" "$bundle/sdk" --ro-bind "$resources/native" "$bundle/native" \
    --ro-bind "$resources/product.json" "$bundle/product.json" \
    --ro-bind "$skill" "$bundle/plugins/codex" \
    --dir /run --dir /tmp --dir /home/test/.codex --dir /work --chdir /work \
    --clearenv --setenv HOME /home/test --setenv CODEX_HOME /home/test/.codex \
    --setenv LANG C.UTF-8 --setenv PATH /tools:/usr/bin:/bin --setenv XDG_RUNTIME_DIR /run \
    python3 -I -B -S - "$bundle" <<'PY'
import json
from pathlib import Path
import signal
import subprocess
import sys

signal.alarm(45)
installer = [sys.executable, "-I", "-B", "-S", Path(sys.argv[1]) / "plugins/codex/install.py"]


def run(*command):
    return subprocess.check_output(command, text=True, timeout=20).strip()


print(run("codex", "--version"))
print(run(*installer))
assert "vibe-logisim" in run("codex", "debug", "prompt-input", "检查一个电路")
server = subprocess.Popen(["codex", "app-server"], text=True, stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)


def request(key, method, **params):
    data = dict(jsonrpc="2.0", method=method, params=params)
    if key is not None:
        data["id"] = key
    print(json.dumps(data), file=server.stdin, flush=True)
    if key is not None:
        for line in server.stdout:
            response = json.loads(line)
            if response.get("id") == key:
                assert "error" not in response, response
                return response["result"]
        raise RuntimeError("Codex app-server stopped")


def skills(key):
    groups = request(key, "skills/list", cwds=[str(Path.cwd())], forceReload=True)
    return [s for group in groups["data"] for s in group["skills"] if s["name"] == "vibe-logisim"]


try:
    request(1, "initialize", clientInfo=dict(name="offline", version="1"),
            capabilities=dict(experimentalApi=True))
    request(None, "initialized")
    skill, = skills(2)
    assert skill["enabled"] and skill["interface"]["displayName"] == "Vibe Logisim"
    print(skill["interface"]["displayName"], skill["scope"], skill["path"])
    launcher = Path(skill["path"]).parent / "scripts/vibe.py"
    cli = [sys.executable, "-I", "-B", "-S", launcher]
    design = "测试 副本.circ"
    print(run(*cli, "run", "--example", "repair", design))
    result = json.loads(run(*cli, "inspect", design, "--json"))
    assert result["name"] == design and result["main"] == "main"
    vectors = [dict(inputs=dict(A=a, B=b), expected=dict(Copy=a, Y=b))
               for a in range(2) for b in range(2)]
    Path("cases.json").write_text(json.dumps(vectors))
    print(run(*cli, "check", design, "cases.json"))
    print(run(*installer, "--remove"))
    assert not skills(3) and not launcher.exists()
finally:
    server.terminate()
    server.wait(5)
PY
