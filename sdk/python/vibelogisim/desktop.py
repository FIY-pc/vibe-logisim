"""One approved workbench window, using the installed application's stdio adapter."""

from __future__ import annotations

import json
import math
import os
import subprocess
import threading
import time
from collections.abc import Mapping
from collections.abc import Sequence as Items
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from uuid import UUID

from ._snapshot import DesktopCandidate, DesktopSnapshot
from .circuit import Component, Port
from .errors import SDKError
from .sequence import Sequence
from .vectors import Vectors

_PROTOCOL = "2025-11-25"
# The desktop adapter returns plain text tool errors. Only the exact pending
# response allows retrying the initial read. Never retry a proposal.
_PENDING = "请先在工作台的外部连接中确认本次请求。"
_STALE = "电路或视图已改变，请重新调用 inspect_circuit。"
_CLOSED = {
    "文件、工程或依赖已改变，连接已关闭。": "The file, project or its dependencies changed. The connection closed.",
    "连接已关闭，请从工作台重新连接。": "The connection closed. Reconnect from the workbench.",
}
_CALL_TIMEOUT = 35  # The adapter gives a desktop call 30 seconds.


def _invalid_reply() -> SDKError:
    return SDKError("Unexpected workbench response. Check your software version.", code="PROTOCOL")


def _sequence(value):
    if isinstance(value, dict):
        return value
    if isinstance(value, Sequence):
        return value.to_dict()
    raise TypeError("Provide a Sequence or a dictionary describing a sequence.")


def _encode(message: dict) -> bytes:
    try:
        line = json.dumps(message, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
    except (TypeError, ValueError, RecursionError):
        raise SDKError("Provide arguments that can be encoded as JSON.", code="INVALID_ARGUMENT") from None
    if len(line) >= 128 * 1024:
        raise SDKError("The request is too large. Split it into smaller requests.", code="INVALID_ARGUMENT")
    return line + b"\n"


class Desktop:
    """An invitation-based connection approved in one workbench window. Use inspect() to
    read a page or offer changes for review and snapshot() to run private experiments.
    Keep the connection open for review. Client.attach() uses a separate desktop grant
    for direct edits.
    """

    @classmethod
    def connect(
        cls, executable: str | os.PathLike, invitation: str, *, approval_timeout: float = 300
    ) -> Desktop:
        """Start the trusted executable by absolute path and wait up to approval_timeout
        seconds for approval of this one-time invitation.
        """
        path = Path(executable)
        if not path.is_absolute() or (os.name == "nt" and path.suffix.lower() != ".exe"):
            raise SDKError("Provide an absolute path to a trusted desktop executable.", code="INVALID_ARGUMENT")
        if (not isinstance(approval_timeout, (int, float)) or approval_timeout < 0
                or not math.isfinite(approval_timeout)):
            raise SDKError("Set approval_timeout to a nonnegative number of seconds.", code="INVALID_ARGUMENT")
        try:
            token = str(UUID(invitation))
        except (ValueError, TypeError, AttributeError):
            raise SDKError("Use the one-time invitation for this connection.", code="INVALID_ARGUMENT") from None
        try:
            proc = subprocess.Popen(
                [str(path), "--mcp", token],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            )
        except (OSError, ValueError):
            raise SDKError("Could not start the workbench connection. Check the application path.",
                           code="DESKTOP_START") from None
        # Do not retain the invitation in process repr / timeout diagnostics.
        proc.args = [str(path), "--mcp", "<redacted>"]
        session = cls(proc)
        try:
            session._initialize(approval_timeout)
            return session
        except BaseException:
            session.close()
            raise

    def __init__(self, proc: subprocess.Popen):
        self._proc = proc
        self._lock = threading.RLock()
        self._serial = 0
        self._closed = False

    def __enter__(self) -> Desktop:
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        """Disconnect this adapter. A pending review expires on disconnect."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            proc = self._proc
            if proc.poll() is None:
                proc.kill()
            proc.wait()
            for stream in (proc.stdin, proc.stdout):
                with suppress(OSError):
                    stream.close()

    def _initialize(self, timeout: float) -> None:
        info = self._exchange("initialize", {
            "protocolVersion": _PROTOCOL, "capabilities": {},
            "clientInfo": {"name": "Vibe Logisim Python SDK", "version": "1"},
        })
        if info.get("protocolVersion") != _PROTOCOL:
            raise _invalid_reply()
        self._exchange("notifications/initialized", {}, notification=True)
        # MCP initialization pairs the adapter, *before* desktop approval.
        deadline = time.monotonic() + timeout
        while True:
            try:
                self.inspect(limit=1)
                return
            except SDKError as exc:
                if exc.code != "APPROVAL_PENDING":
                    raise
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise SDKError("The workbench did not approve the connection before the timeout.",
                               code="APPROVAL_TIMEOUT")
            time.sleep(min(0.4, remaining))

    def _exchange(self, method: str, params: dict, *, notification: bool = False) -> dict:
        with self._lock:
            if self._closed:
                raise SDKError("The workbench connection is closed.", code="DISCONNECTED")
            request = {"jsonrpc": "2.0", "method": method, "params": params}
            if not notification:
                self._serial += 1
                request["id"] = self._serial
            line = _encode(request)
            proc = self._proc
            # A stalled write or a lost response must not leave a reply for a
            # later call. Terminate only our adapter, never the user's window.
            watchdog = threading.Timer(_CALL_TIMEOUT, proc.kill)
            watchdog.start()
            try:
                proc.stdin.write(line)
                proc.stdin.flush()
                if notification:
                    return {}
                raw = proc.stdout.readline(512 * 1024)
                if not raw:
                    raise EOFError
                reply = json.loads(raw)
                if (not isinstance(reply, dict) or reply.get("jsonrpc") != "2.0"
                        or reply.get("id") != self._serial):
                    raise _invalid_reply()
            except (OSError, EOFError):
                self.close()
                raise SDKError("The workbench connection was interrupted or denied. Reconnect to try again.",
                               code="DISCONNECTED") from None
            except (ValueError, RecursionError):
                self.close()
                raise _invalid_reply() from None
            except BaseException:
                self.close()
                raise
            finally:
                watchdog.cancel()
                watchdog.join()
            if "error" in reply:
                raise SDKError("The workbench rejected the request. Check the arguments and software version.",
                               code="REQUEST_REJECTED")
            if not isinstance(reply.get("result"), dict):
                raise _invalid_reply()
            return reply["result"]

    def _call(self, name: str, **args) -> dict:
        arguments = {k: v for k, v in args.items() if v is not None}
        result = self._exchange("tools/call", {"name": name, "arguments": arguments})
        if result.get("isError"):
            content = result.get("content")
            if not isinstance(content, list) or not content or not isinstance(content[0], dict):
                raise _invalid_reply()
            message = content[0].get("text")
            if not isinstance(message, str):
                raise _invalid_reply()
            if message == _STALE:
                raise SDKError("The circuit or view changed. Call desk.inspect() again.", code="STALE")
            if message in _CLOSED:
                raise SDKError(_CLOSED[message], code="DISCONNECTED")
            if message == _PENDING:
                raise SDKError("Approve this request in the workbench under External Connections.",
                               code="APPROVAL_PENDING")
            raise SDKError(message, code="DESKTOP_REJECTED")
        data = result.get("structuredContent")
        if not isinstance(data, dict):
            raise _invalid_reply()
        if (name != "propose_edits" and "snapshot" in arguments
                and data.get("snapshot") != args["snapshot"]):
            raise _invalid_reply()
        if "circuit" in arguments and data.get("circuit") != arguments["circuit"]:
            raise _invalid_reply()
        return data

    def snapshot(self) -> DesktopSnapshot:
        """Use this file's unsaved design for independent experiments from power-on."""
        return DesktopSnapshot(self)

    def inspect(self, circuit: str | None = None, *, limit: int = 40) -> DesktopPage:
        """Inspect an open definition. The default is the visible instance's definition."""
        data = self._call("inspect_circuit", circuit=circuit, limit=limit)
        try:
            if (not isinstance(data["snapshot"], str) or not data["snapshot"]
                    or not isinstance(data["items"], list)
                    or not isinstance(data["view"], dict) or "circuit" not in data["view"]
                    or not isinstance(data["proposals"], dict)
                    or not {"enabled", "pending"} <= data["proposals"].keys()):
                raise _invalid_reply()
            return DesktopPage(
                self, data["circuit"], data["snapshot"], data["revision"], data["dirty"],
                data["view"], data["circuits"], data["proposals"], data["items"], data["next"], limit,
                data.get("scope"), data.get("document"), data.get("dependencies"),
            )
        except KeyError:
            raise _invalid_reply() from None


@dataclass(frozen=True)
class DesktopPage:
    """Object IDs belong to this snapshot. Reinspect after a change."""

    _desktop: Desktop = field(repr=False)
    circuit: str
    snapshot: str
    revision: str
    dirty: bool
    view: dict
    circuits: list[str]
    proposals: dict
    items: list[dict]
    next: int | None
    _limit: int = field(repr=False)
    _scope: str | None = field(default=None, repr=False)
    _document: str | None = field(default=None, repr=False)
    _dependencies: str | None = field(default=None, repr=False)

    def all_items(self) -> list[dict]:
        """Collect all pages of components and wires from this snapshot."""
        items = list(self.items)
        offset = self.next
        while offset is not None:
            if offset != len(items):
                raise _invalid_reply()
            page = self._desktop._call(
                "inspect_circuit", circuit=self.circuit, snapshot=self.snapshot,
                offset=offset, limit=self._limit,
            )
            if not isinstance(page.get("items"), list) or not page["items"] or "next" not in page:
                raise _invalid_reply()
            items.extend(page["items"])
            offset = page["next"]
        return items

    def connections(self, ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40) -> dict:
        """Trace electrical contacts and wire bits. Omit ids for the current selection."""
        return self._desktop._call(
            "trace_connections", circuit=self.circuit, snapshot=self.snapshot,
            ids=ids, offset=offset, limit=limit,
        )

    def signals(self, ids: Items[str] | None = None, *, offset: int = 0, limit: int = 40) -> dict:
        """Read one page of a matching visible frame without driving the clock. Later pages
        may see a newer frame.
        """
        return self._desktop._call(
            "read_signals", snapshot=self.snapshot, ids=ids, offset=offset, limit=limit,
        )

    def check_vectors(self, vectors: list[dict] | Vectors) -> dict:
        """Run independent pin combinations in fresh isolated simulations."""
        return self._desktop._call(
            "check_vectors", circuit=self.circuit, snapshot=self.snapshot,
            vectors=vectors.to_list() if isinstance(vectors, Vectors) else vectors,
        )

    def check_timing(self, sequence: dict | Sequence) -> dict:
        """Check an isolated sequence of ticks. Tick zero precedes clock advance."""
        return self._desktop._call(
            "check_timing", circuit=self.circuit, snapshot=self.snapshot, sequence=_sequence(sequence),
        )

    def propose(
        self, reason: str, *, remove_wires: Items[str] = (), wires: Items[Items[Items[int]]] = (),
        attributes: Mapping[Component, Mapping[str, str]] | Items[dict] = (),
        vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None,
    ) -> dict:
        """Offer one change for desktop review. Keep this connection open for the decision."""
        return self._offer(reason, removeWires=remove_wires, wires=wires,
                           attributes=self._attributes(attributes), vectors=vectors, sequence=sequence)

    def preview(
        self, reason: str, *, remove_wires: Items[str] = (), wires: Items[Items[Items[int]]] = (),
        attributes: Mapping[Component, Mapping[str, str]] | Items[dict] = (),
        vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None,
    ) -> DesktopCandidate:
        """Try one private change. Only candidate.propose() sends it for review."""
        return self._offer(reason, private=True, removeWires=remove_wires, wires=wires,
                           attributes=self._attributes(attributes), vectors=vectors, sequence=sequence)

    def _attributes(self, attributes):
        if isinstance(attributes, Mapping):
            def update(component, values):
                if not isinstance(component, Component) or not isinstance(values, Mapping):
                    raise TypeError("Map components on this page to dictionaries of attribute names and values.")
                self._check_member(component)
                return {"component": component.id, "values": dict(values)}
            attributes = [update(c, vals) for c, vals in attributes.items()]
        return attributes

    def _check_member(self, item: Component | Port):
        circuit = item.circuit
        doc = circuit._owner
        if (not isinstance(doc, DesktopSnapshot) or doc._desktop is not self._desktop
                or circuit.name != self.circuit or circuit._path):
            raise SDKError("Select a component or port from the circuit definition visible through this connection.",
                           code="REFERENCE")
        if (doc._pipe.scope != self._scope or doc.document != self._document
                or doc.dependencies != self._dependencies or doc.revision != self.revision
                or doc._tokens[self.circuit] != self.snapshot):
            raise SDKError("The object and the current page come from different snapshots. Read the circuit again.",
                           code="STALE")
        item._check()

    def _endpoint(self, endpoint: Port | tuple[str, int]) -> dict:
        if isinstance(endpoint, Port):
            self._check_member(endpoint)
            return endpoint._address()
        component, port = endpoint
        if not isinstance(component, str) or type(port) is not int or port < 0:
            raise ValueError("Provide the component ID and a zero-based port index.")
        return {"component": component, "port": port}

    def replace_input(
        self, target: Port | tuple[str, int], source: Port | tuple[str, int], *, reason: str,
        vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None,
    ) -> dict:
        """Propose a driver replacement for desktop review using snapshot ports or
        (component ID, port index) pairs. Use preview_input() for a private trial.
        """
        change = {"source": self._endpoint(source), "target": self._endpoint(target)}
        return self._offer(reason, replaceInput=change, vectors=vectors, sequence=sequence)

    def preview_input(
        self, target: Port | tuple[str, int], source: Port | tuple[str, int], *, reason: str,
        vectors: Vectors | Items[dict] = (), sequence: dict | Sequence | None = None,
    ) -> DesktopCandidate:
        """Try a replacement in private, keeping the original available for comparison."""
        change = {"source": self._endpoint(source), "target": self._endpoint(target)}
        return self._offer(reason, private=True, replaceInput=change, vectors=vectors, sequence=sequence)

    def _offer(self, reason: str, *, private=False, **fields):
        if isinstance(fields.get("vectors"), Vectors):
            fields["vectors"] = fields["vectors"].to_list()
        if fields.get("sequence") is not None:
            fields["sequence"] = _sequence(fields["sequence"])
        if self.view["circuit"] != self.circuit or not self.proposals["enabled"]:
            raise SDKError("Enable edit proposals in the workbench and read the visible circuit again.",
                           code="REVIEW_DISABLED")
        if self.proposals["pending"] is not None:
            raise SDKError("Wait for the pending proposal to be reviewed, then read the circuit again.",
                           code="REVIEW_PENDING")
        if private:
            # Never send a provisional patch to a server advertising only
            # immediate offers, even if it would ignore unknown arguments.
            if self.proposals.get("previewOnly") is not True:
                raise SDKError("Update the workbench to preview edits privately.", code="UNSUPPORTED")
            fields["previewOnly"] = True
        receipt = self._desktop._call(
            "propose_edits", snapshot=self.snapshot, reason=reason, **fields,
        )
        if private:
            return DesktopCandidate(self, receipt)
        if receipt.get("state") != "pending" or receipt.get("circuit") != self.circuit or not receipt.get("id"):
            raise _invalid_reply()
        return receipt
