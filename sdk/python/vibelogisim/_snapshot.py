"""Adapt one authorized desktop revision to the read side of a circuit document."""
from __future__ import annotations

from .cases import CircuitTest
from .circuit import Component, Port
from .errors import SDKError
from .evidence import Failure
from .project import _Document
from .sequence import Report as TimingReport
from .sequence import Sequence
from .vectors import Report as VectorReport
from .vectors import Vectors

_PAGE_SIZE = 40


def _invalid():
    return SDKError(
        "Could not verify the circuit or experiment returned by the workbench. Check your software version.",
        code="PROTOCOL")


def _stale():
    return SDKError("The circuit or view changed. Call desk.snapshot() again.", code="STALE")


def _collect(desk, tool, first, identity=None, *, fetch=None):
    """Page tokens are opaque. A large component can span multiple port pages."""
    name, token = first["circuit"], first["snapshot"]
    offset = 0
    page = first
    while True:
        if page["circuit"] != name or page["snapshot"] != token:
            raise _stale()
        if identity and any(page.get(k) != v for k, v in identity.items()):
            raise _stale()
        if not isinstance(page.get("items"), list) or "next" not in page:
            raise _invalid()
        yield from page["items"]
        following = page["next"]
        if following is None:
            return
        if type(following) is not int or following <= offset or not page["items"]:
            raise _invalid()
        if identity and following != offset + len(page["items"]):
            raise _invalid()
        offset = following
        page = fetch(offset) if fetch else desk._call(
            tool, circuit=name, snapshot=token, offset=offset, limit=_PAGE_SIZE)


def _sheet(desk, first, identity):
    parts, wires = [], []
    for item in _collect(desk, "inspect_circuit", first, identity):
        if item["kind"] == "component":
            parts.append({
                "id": item["id"], "name": item["part"], "attributes": item["attributes"],
                "location": item["location"], "library": None if item["subcircuit"] else item["origin"],
            })
        elif item["kind"] == "wire":
            wires.append(item)
        else:
            raise _invalid()
    return {"name": first["circuit"], "components": parts, "wires": wires}


def _ports(desk, circuit, snapshot, wiring=False):
    def fetch(offset):
        return desk._call("inspect_ports", circuit=circuit, snapshot=snapshot, offset=offset,
                          limit=_PAGE_SIZE, **({"wiring": True} if wiring else {}))

    first = fetch(0)
    if first["snapshot"] != snapshot or first["circuit"] != circuit:
        raise _stale()
    focus, _ = _network(first, _collect(desk, "inspect_ports", first, fetch=fetch), wiring)
    return focus


def _network(first, rows, wiring):
    parts, nets, errors, uncertain = {}, {}, [], set()
    atoms, bundles, segments, groups, names = [], [], [], {}, {}
    for row in rows:
        if "atom" in row:
            atoms.append(row["atom"])
            continue
        if "bundle" in row:
            bundles.append(row["bundle"])
            continue
        if "segment" in row:
            segments.append(row["segment"])
            continue
        if "widthConflict" in row:
            index = row["widthConflict"]
            if index == len(errors):
                errors.append({"points": []})
            if index != len(errors) - 1 or index < 0:
                raise _invalid()
            errors[index]["points"].extend(row["points"])
            continue
        component = row["componentId"]
        if group := row.get("tunnelGroup"):
            groups.setdefault(group, set()).add(component)
        names[component] = {k: row.get(k) for k in ("factoryClass", "factoryName", "location")}
        ends = parts.setdefault(component, {})
        for end in row["ends"]:
            index = end["index"]
            if index in ends:
                raise _invalid()
            ends[index] = end
            for bit in end.get("netBits", ()):
                if net := bit.get("netId"):
                    if bit.get("uncertain"):
                        uncertain.add(net)
                    nets.setdefault(net, []).append(
                        {"componentId": component, "endIndex": index, "bit": bit["bit"],
                         "location": end["location"]}
                    )
    if len(errors) != first["widthIncompatibilities"]:
        raise _invalid()
    focus = {
        "circuit": first["circuit"],
        "widthIncompatibilities": errors,
        "uncertainNets": sorted(uncertain),
        "components": [{"componentId": c, "ends": list(ends.values()), **names[c]}
                       for c, ends in parts.items()],
        "bitNets": [{"netId": net, "contacts": contacts} for net, contacts in nets.items()],
    }
    if wiring:
        owned = {}
        for atom in atoms:
            if atom["wireId"] is not None:
                owned.setdefault(atom["bundleId"], set()).add(atom["wireId"])
        for bundle in bundles:
            bundle["wireIds"] = sorted(owned.get(bundle["bundleId"], ()))
        tunnels = [{"componentId": key, "sameLabelPeers": group}
                   for group in groups.values() for key in group]
        focus.update(wires=atoms, wireBundles=bundles, tunnels=tunnels)
    return focus, segments


class _Experiments:
    """Only this snapshot's independent experiments can be advanced or stopped."""

    max_ticks = 65536

    def __init__(self, desk, scope, revision):
        self.desk = desk
        self.proc = desk._proc
        self.scope = scope
        self.revision = revision
        self.runs = {}
        self._selection = None
        self.ended = False

    @property
    def closed(self):
        return self.ended or self.desk._closed

    def _prepare(self, *, circuit, keep, pins=(), preview=None, start=None):
        # Select free terminals by address. The host decides where and at
        # what width to attach the temporary pins from this revision.
        addresses = [{k: pin[k] for k in ("component", "port")} for pin in pins]
        selection = {"op": "fragment", "circuit": circuit, "keep": keep, "pins": addresses}
        # A connection holds only one selection. A different snapshot may
        # have prepared its own in the meantime, even at the same revision.
        if start and self._selection and self._selection[:3] == (selection, preview, self.desk._serial):
            return dict(start, fragment=self._selection[3])

        def fetch(offset):
            action = dict(op="page", offset=offset, fragment=token)
            reply = self.desk._call("run_experiment", scope=self.scope, action=action)
            if reply["revision"] != revision:
                raise _stale()
            return reply

        first = self.desk._call("run_experiment", scope=self.scope, action=selection)
        revision, token = first["revision"], first["snapshot"]
        if (first["circuit"] != circuit or not isinstance(revision, str) or not revision
                or not isinstance(token, str) or not token):
            raise _invalid()
        if start:
            if revision != preview:
                raise _stale()
            return dict(start, fragment=token)
        rows = _collect(self.desk, "run_experiment", first, fetch=fetch)
        focus, wires = _network(first, rows, True)
        self._selection = selection, revision, self.desk._serial, token
        return {"revision": revision, "focus": focus, "wires": wires}

    def request(self, op, *, revision=None, draft=None, **params):
        with self.desk._lock:
            if self.closed:
                if op == "stop":
                    return
                raise SDKError("The desktop experiment is closed.", code="CLOSED")
            run = params.get("run")
            if op in ("start", "fragment"):
                if revision != self.revision or draft is not None:
                    raise _stale()
            elif run not in self.runs:
                raise SDKError("The experiment belongs to another snapshot.", code="REFERENCE")
            try:
                expected = self.revision
                action = dict(op=op, **params)
                if op == "fragment":
                    action = self._prepare(**params)
                    if "start" not in params:
                        return action
                    op, expected = "start", params["preview"]
                reply = self.desk._call("run_experiment", scope=self.scope, action=action)
            except (KeyError, TypeError, AttributeError):
                raise _invalid() from None
            except SDKError as exc:
                if exc.code == "STALE":
                    self.ended = True
                    raise _stale() from None
                raise
            if op == "start":
                run = reply.get("run")
                if not isinstance(run, str) or not run or run in self.runs:
                    raise _invalid()
                self.runs[run] = expected
            elif reply.get("run") != run:
                raise _invalid()
            if op == "stop":
                if reply.get("stopped") is not True:
                    raise _invalid()
                del self.runs[run]
            elif (reply.get("revision") != self.runs[run]
                  or (op == "device" and (type(reply.get("supported")) is not bool or "values" not in reply))
                  or (op != "device" and not isinstance(reply.get("signals"), dict))
                  or type(reply.get("ticks")) is not int or not isinstance(reply.get("engine"), str)):
                raise _invalid()
            return reply

    def close(self):
        with self.desk._lock:
            if self.closed:
                return
            first_error = None
            for run in tuple(self.runs):
                try:
                    self.request("stop", run=run)
                except SDKError as exc:
                    first_error = first_error or exc
            self.ended = True
            if first_error is not None:
                raise first_error


class DesktopSnapshot(_Document):
    """Read-only design, including unsaved work. Closing it leaves the desktop connected."""

    _draft = None
    origin = "desktop"

    def __init__(self, desktop):
        self._desktop = desktop
        first = desktop._call("inspect_circuit", limit=_PAGE_SIZE)
        self._tokens = {}
        self._port_tokens = {}
        try:
            identity = {k: first[k] for k in ("scope", "document", "dependencies", "revision")}
            if not all(isinstance(v, str) and v for v in identity.values()):
                raise _invalid()
            self._pipe = _Experiments(desktop, first["scope"], first["revision"])
            sheets = []
            for name in first["circuits"]:
                page = first if name == first["circuit"] else desktop._call(
                    "inspect_circuit", circuit=name, limit=_PAGE_SIZE)
                if name in self._tokens or not isinstance(page["snapshot"], str) or not page["snapshot"]:
                    raise _invalid()
                self._tokens[name] = page["snapshot"]
                self._port_tokens[name] = page.get("portSnapshot", page["snapshot"])
                sheets.append(_sheet(desktop, page, identity))
            if first["main"] not in self._tokens or first["circuit"] not in self._tokens:
                raise _invalid()
            self._replace({
                "main": first["main"], "revision": first["revision"], "dirty": first["dirty"],
                "path": None, "document": first["document"], "dependencies": first["dependencies"],
                "circuits": sheets,
            })
        except (KeyError, TypeError, AttributeError):
            raise _invalid() from None

    @property
    def _closed(self):
        return self._pipe.closed

    def _change(self, op, **args):
        raise SDKError("Desktop snapshots are read-only. Use desk.inspect() to propose changes for review.",
                       code="READ_ONLY")

    def _picture(self, path, circuit, row, *, focus=None):
        raise SDKError(
            "One-time connections cannot render diagrams. Use the snapshot's show() method to point to a location.",
            code="UNAVAILABLE")

    def _focus(self, name, *, wiring=False, geometry=False):
        if geometry:
            raise SDKError("Desktop snapshots do not include component dimensions.", code="UNAVAILABLE")
        if name not in self._observations or wiring and "wireBundles" not in self._observations[name]:
            try:
                self._cache(_ports(self._desktop, name, self._port_tokens[name], wiring))
            except SDKError as exc:
                if exc.code == "STALE":
                    self._pipe.ended = True
                    raise _stale() from None
                raise
            except (KeyError, TypeError, AttributeError):
                raise _invalid() from None
        return self._observations[name]

    def _fragment_focus(self, name):
        return self._focus(name, wiring=True)

    def show(self, target: Component | Port | Failure | TimingReport | VectorReport, *, message: str | None = None,
             cases: Vectors | Sequence | CircuitTest | None = None) -> None:
        """Offer an exact location without moving the pointer or changing the visible circuit.

        The user can choose to visit the latest location while connected.
        Optional expectations are tested on the target definition, from power-on,
        only when the user asks. No live signal is changed and no edit is proposed.
        """
        if isinstance(target, (TimingReport, VectorReport)):
            if cases is not None:
                raise ValueError("To supply separate cases, select a component or port instead of a report.")
            # The default annotation is shown to the user in the desktop workbench.
            cases = CircuitTest.from_failure(target)
            row = target.failed[0]
            if isinstance(target, TimingReport):
                if message is None:
                    message = f"第 {row.tick} 步，预期 {row.expected}，读到 {row.value if row.value is not None else row.bits}"
                target = row.failure()
            else:
                signal = row.failed_outputs[0]
                if message is None:
                    message = f"预期 {row.expected[signal]}，读到 {row.actual[signal]}（二进制）"
                target = row.sample.port(self, signal)
        if isinstance(target, Failure):
            if message is None:
                batch = f" · 第 {target.source.batch} 批输入" if target.source.batch else ""
                message = (f"T{target.ticks}{batch} · "
                           f"{target.signal} = {target.actual}，预期 {target.expected:0{len(target.actual)}b}")
            target = target.port(self)
        if not isinstance(target, (Port, Component)) or target.circuit._owner is not self:
            raise SDKError("Select a component or port from the current desktop snapshot.", code="REFERENCE")
        target._check()
        if message is not None and (not isinstance(message, str) or len(message) > 240
                                    or not message.isprintable() and message != ""):
            raise SDKError("Use a single line of plain text up to 240 characters for the location message.",
                           code="INVALID_ARGUMENT")
        component = target.component if isinstance(target, Port) else target
        circuit = component.circuit
        offer = {}
        if cases is not None:
            test = cases if isinstance(cases, CircuitTest) else CircuitTest(circuit.name, cases)
            if test.circuit != circuit.name:
                raise ValueError("The test case and the selected object refer to different circuits.")
            offer["cases"] = test.to_dict()["cases"]
        try:
            reply = self._desktop._call(
                "point_to", scope=self._pipe.scope, root=circuit._root, path=list(circuit._path),
                component=component.id, port=target.index if isinstance(target, Port) else None,
                message=message, **offer,
            )
            if reply.get("offered") is not True:
                raise _invalid()
        except SDKError as exc:
            if exc.code == "STALE":
                self._pipe.ended = True
                raise _stale() from None
            raise

    def close(self) -> None:
        """End this snapshot's experiments and leave the approved desktop connection open."""
        self._pipe.close()

    def __exit__(self, exc_type, *args):
        try:
            self.close()
        except SDKError:
            if exc_type is None:
                raise


class _PrivateChannel:
    """Route every page, port query and experiment through one candidate."""

    def __init__(self, page, receipt):
        self._desk = page._desktop
        self._lock = self._desk._lock
        self._proc = self._desk._proc
        self._key = receipt["id"]
        self._identity = {key: receipt.get(key) for key in ("scope", "document", "revision")}
        self._identity["dependencies"] = page._dependencies
        self.done = False

    @property
    def _serial(self):
        return self._desk._serial

    @property
    def _closed(self):
        return self.done or self._desk._closed

    def _call(self, tool, **args):
        with self._lock:
            if self._closed:
                raise SDKError("This candidate is closed.", code="CLOSED")
            if tool not in ("inspect_circuit", "inspect_ports", "run_experiment"):
                raise SDKError("A candidate supports private experiments only. It cannot control the live workbench.",
                               code="READ_ONLY")
            result = self._desk._call(tool, candidate=self._key, **args)
            if tool == "inspect_circuit" and any(result.get(k) != v for k, v in self._identity.items()):
                raise _stale()
            return result

    def finish(self, action):
        with self._lock:
            if self._closed:
                if action == "discard":
                    return
                raise SDKError("This candidate is closed.", code="CLOSED")
            try:
                receipt = self._desk._call("finish_preview", candidate=self._key, action=action)
            except SDKError as error:
                # Navigating away, revoking permission or closing the
                # connection already disposes of this candidate on the host.
                if action != "discard" or error.code not in ("STALE", "DISCONNECTED", "CLOSED"):
                    raise
                receipt = None
            self.done = True
            return receipt


class DesktopCandidate(DesktopSnapshot):
    """One private, immutable desk edit. Exit without proposing to discard it."""

    origin = "draft"

    def __init__(self, page, receipt):
        self._circuit = page.circuit
        if (receipt.get("state") != "private" or not isinstance(receipt.get("id"), str)
                or not receipt["id"]):
            raise _invalid()
        channel = _PrivateChannel(page, receipt)
        try:
            if (receipt.get("circuit") != page.circuit or receipt.get("scope") == page._scope
                    or receipt.get("revision") == page.revision
                    or not isinstance(receipt.get("document"), str)
                    or not receipt["document"].startswith("candidate:")):
                raise _invalid()
            super().__init__(channel)
        except BaseException:
            try:
                channel.finish("discard")
            except SDKError:
                pass
            raise

    def propose(self) -> dict:
        """Send this exact change once. Only a decision in the window can apply it."""
        receipt = self._desktop.finish("submit")
        if (receipt.get("state") != "pending" or receipt.get("circuit") != self._circuit
                or not receipt.get("id")):
            raise _invalid()
        return receipt

    def close(self) -> None:
        """Discard the private trial if it has not been proposed. Submitted offers stay
        under desktop review.
        """
        # The host drops every private run and fragment together. No
        # individual stop requests can be valid after a successful offer.
        self._desktop.finish("discard")
