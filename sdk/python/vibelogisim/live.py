"""Discover workbenches and work on attached, unsaved documents."""
from __future__ import annotations

import base64
import json
import os
import re
from collections.abc import Iterable
from contextlib import ExitStack, contextmanager
from hashlib import sha256
from os import PathLike
from pathlib import Path

from ._transport import Pipe
from .circuit import Circuit, Component, Port, Wire, _targets
from .errors import SDKError
from .project import Project, _EditableProject
from .vectors import Row

_STATUS = {
    "current": "The original document and revision are active.",
    "inactive": "Switch back to the original document to check this reference.",
    "changed": "The circuit has changed. Check the location again.",
}
_SOURCE = ("window", "document", "revision")
_LOCAL_LINK = re.compile(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})/#[0-9a-f]{32}")


def _ids(text):
    """Allow Chinese text next to a marker, never a prefix of a longer identifier."""
    if not isinstance(text, str):
        raise TypeError("Provide a canvas or change reference.")
    token = re.compile("[0-9a-f]{12}")
    if token.fullmatch(text.strip()):
        return [text.strip()]
    matches = re.findall(r"(?<![0-9A-Za-z_])VL#([0-9A-Za-z_]*)", text)
    if not matches or not all(map(token.fullmatch, matches)):
        raise SDKError("Paste the complete reference. VL# must be followed by 12 lowercase hexadecimal digits.", code="REFERENCE")
    return matches


def _one(text):
    ids = _ids(text)
    if len(ids) != 1:
        raise SDKError("More than one reference found. Specify one.", code="AMBIGUOUS")
    return ids[0]


def _strings(data, keys):
    return isinstance(data, dict) and all(isinstance(data.get(k), str) and data[k] for k in keys)


def _read(pipe, key, image=None):
    result = pipe.request("reference", id=key, image=image is not None)
    if (not isinstance(result, dict) or result.get("id") != key
            or not isinstance(result.get("label"), str)
            or not isinstance(result.get("status"), str) or result["status"] not in _STATUS
            or not _strings(result, _SOURCE)
            or (result.get("kind") == "change" and not _strings(result, ["entry"]))):
        raise SDKError("The reference does not match the request. Copy it again.", code="PROTOCOL")
    png = result.pop("png", None)
    if image is not None:
        result["image"] = None
        if png is not None:
            data = base64.b64decode(png, validate=True)
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                raise SDKError("The reference image is not a valid PNG.", code="PROTOCOL")
            with Path(image).open("xb") as f:
                f.write(data)
            result["image"] = str(image)
    return result


def _valid_change(data, circuit=None):
    if not _strings(data, ("id", "window", "document", "entry", "label")):
        return False
    if data.get("kind") != "change" or data.get("circuit") != circuit:
        return False
    for key in ("changedCircuits", "currentChangedCircuits"):
        names = data.get(key)
        if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
            return False
    for key in ("before", "after", "current"):
        version = data.get(key)
        if not _strings(version, ["revision"]):
            return False
        if circuit is None and "xml" in version:
            return False
        if circuit is not None and ("xml" not in version or not isinstance(version["xml"], (str, type(None)))):
            return False
    return True


def _workspace_identity():
    # Keep only a digest. A new attach must not silently switch grants, user
    # directories or runtimes while discovery still talks to an old process.
    keys = ("VIBE_WORKSPACE_CONNECTION", "LOCALAPPDATA" if os.name == "nt" else "HOME",
            "VIBE_SDK_APP", "VIBE_SDK_BIN", "VIBE_WORKBENCH_RESOURCES", "PATH")
    fields = [os.getpid(), *(os.environ.get(key) for key in keys)]
    return sha256(json.dumps(fields).encode()).digest()


class Client:
    """One program's desktop access. Use a context manager or call close().

    Discovery is lazy and reusable. Every attachment owns a separate channel.
    Use one caller at a time. File projects do not belong to a client.
    """

    def __init__(self) -> None:
        self._identity = _workspace_identity()
        self._closed = False
        self._discovery = None
        self._projects = set()

    def _check(self):
        if self._closed:
            raise SDKError("The client is closed.", code="CLOSED")
        if self._identity != _workspace_identity():
            raise SDKError("The workbench connection environment changed. Create a new Client.",
                           code="STALE_WORKSPACE")

    def __enter__(self) -> Client:
        self._check()
        return self

    def __exit__(self, *_):
        self.close()

    def close(self) -> None:
        """Release this client's channels, leaving the user's integration enabled."""
        self._closed = True
        with ExitStack() as cleanup:
            if self._discovery is not None:
                cleanup.callback(self._discovery.close)
                self._discovery = None
            for doc in self._projects:
                cleanup.callback(doc.close)

    @contextmanager
    def _lookup(self):
        self._check()
        if self._discovery is None:
            self._discovery = Pipe(desktop=True)
        try:
            yield self._discovery
        except BaseException as exc:
            # Never retry a failed request. Retain a healthy channel after an
            # ordinary rejection, discard a broken or interrupted one.
            if not isinstance(exc, SDKError) or exc.code == "BACKEND":
                pipe, self._discovery = self._discovery, None
                pipe.close()
            raise

    def windows(self) -> list[dict]:
        """List enabled desktop windows. Pass a window identifier to attach() when multiple
        documents match.
        """
        with self._lookup() as pipe:
            return pipe.request("windows")

    def reference(self, text: str, *, image: str | PathLike[str] | None = None) -> dict:
        """Resolve a copied VL# reference. For kind='change', call change(text) to
        review the edit. Otherwise this is a canvas selection. Optionally save its
        original PNG to a new file. Clock and input values may have changed.
        """
        key = _one(text)
        with self._lookup() as pipe:
            return _read(pipe, key, image)

    def change(self, text: str, *, circuit: str | None = None) -> dict:
        """Read one workbench edit from a receipt's change or a copied VL# reference.
        changedCircuits covers before to after, currentChangedCircuits covers after
        to current. Pass circuit to include that definition's XML in all three
        versions (None when absent). Use attach(change=result) for the current design.
        """
        key = _one(text)
        if circuit is not None and (not isinstance(circuit, str) or not circuit.strip()):
            raise ValueError("Specify a circuit name.")
        with self._lookup() as pipe:
            result = pipe.request("change", id=key, circuit=circuit)
            if not _valid_change(result, circuit) or result["id"] != key:
                raise SDKError("The change does not match the request. Read it again.", code="PROTOCOL")
            return result

    def attach(
        self, path: str | PathLike[str] | None = None, *, window: str | None = None,
        reference: str | dict | None = None, change: dict | None = None,
    ) -> AttachedProject:
        """Connect to one enabled workbench document, including unsaved changes. Use path
        or window to select it, reference alone for a copied selection, or change alone
        for a Client.change() result. The latter checks the current revision from
        that read, even if the original edit was earlier. Stale selections fail.
        """
        self._check()
        doc = AttachedProject(path, window, reference, change)
        doc._client = self
        self._projects.add(doc)
        return doc

    def _point(self, operation, targets, mark):
        self._check()
        marked = _targets(mark)
        if not (targets or marked):
            raise ValueError("Specify at least one component, port or wire.")
        first = (targets or marked)[0]
        if not isinstance(first, (Component, Port, Wire)):
            raise TypeError("Select a component, port or wire in the circuit.")
        circuit = first.circuit
        doc = circuit._owner
        circuit._check()
        if doc not in self._projects:
            raise SDKError("Select objects from the workbench document attached to this Client.", code="REFERENCE")
        focus = circuit._point_at(targets, marked)
        reply = doc._request(operation, circuit=circuit.name, focus=focus)
        url = reply.get("url") if isinstance(reply, dict) else None
        match = _LOCAL_LINK.fullmatch(url) if isinstance(url, str) else None
        if not match or int(match[1]) > 65535:
            raise SDKError("The workbench did not return a valid local link to the circuit.", code="PROTOCOL")
        return url

    def location(
        self, *targets: Component | Port | Wire,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> str:
        """Return a local link without moving the viewport. Select objects from one
        instance in an attachment owned by this client. Use mark for emphasis.
        """
        return self._point("location", targets, mark)

    def show(
        self, *targets: Component | Port | Wire,
        mark: Component | Port | Wire | Iterable[Component | Port | Wire] | None = None,
    ) -> str:
        """Immediately point to the selected objects in the workbench and return the link.
        Use location() to leave navigation to the reader.
        """
        return self._point("show", targets, mark)


def reference(text, *, image=None):
    with Client() as client:
        return client.reference(text, image=image)


def windows():
    with Client() as client:
        return client.windows()


def _select(targets, path, window):
    if path is not None:
        expected = os.path.normcase(Path(path).resolve())
        targets = [t for t in targets if t["path"] and
                   os.path.normcase(Path(t["path"]).resolve()) == expected]
    if window is not None:
        targets = [t for t in targets if t["window"] == window]
    if not targets:
        menu = ("Assistant > Assistant settings > Codex" if "VIBE_WORKSPACE_CONNECTION" in os.environ
                else "File > External connections")
        raise SDKError(f"No matching circuit. Open the circuit and check access under {menu}.", code="NOT_FOUND")
    if len(targets) != 1:
        raise SDKError("Multiple workspaces match. Use Project.windows() or vibelogisim live list to choose a window.", code="AMBIGUOUS")
    return targets[0]


class AttachedProject(_EditableProject):
    """A branch from Client.attach() or Project.attach() including unsaved work. simulate()
    starts privately from power-on. signals() and sample() read the running desktop.
    apply() and replace() commit to its undo history under the workbench save policy.
    """

    window: str
    referenced: dict | None
    origin = "desktop"
    _client = None

    def __init__(self, path, window, reference=None, change=None):
        if change is not None:
            if path is not None or window is not None or reference is not None:
                raise ValueError("Use change alone, without a path, window or canvas reference.")
            if not isinstance(change, dict) or not _valid_change(change, change.get("circuit")):
                raise SDKError("Read the change with client.change(text) first.", code="REFERENCE")
        if reference is not None and (path is not None or window is not None):
            raise ValueError("Use reference alone, without a path or window.")
        prior = reference if isinstance(reference, dict) else None
        key = None
        if reference is not None:
            key = _one(prior.get("id") if prior is not None else reference)
        self._closed = False
        self._pipe = Pipe(desktop=True)
        try:
            ref = None
            expected = None
            if key is not None:
                ref = _read(self._pipe, key)
                if ref.get("kind") == "change":
                    raise SDKError("This reference points to a change. Read it with client.change(text) first.",
                                   code="REFERENCE")
                if prior is not None and any(prior.get(k) != ref[k] for k in _SOURCE):
                    raise SDKError("The source of the reference changed. Copy it again.", code="STALE_WORKSPACE")
                if ref["status"] != "current":
                    raise SDKError(_STATUS[ref["status"]], code="STALE_WORKSPACE")
                window = ref["window"]
                expected = ref
            elif change is not None:
                # Resolve the original entry under this connection. Its revision is
                # the historical after image, never the base for today's edit.
                original = _read(self._pipe, _one(change["id"]))
                if (original.get("kind") != "change" or original["status"] == "inactive"
                        or any(original[k] != change[k] for k in ("id", "window", "document", "entry"))
                        or original["revision"] != change["after"]["revision"]):
                    raise SDKError("The original change or document has changed. Check it again.",
                                   code="STALE_WORKSPACE")
                window = change["window"]
                expected = dict(window=window, document=change["document"], revision=change["current"]["revision"])
            target = _select(self._pipe.request("windows"), path, window)
            if expected is not None and any(target.get(k) != expected[k] for k in _SOURCE):
                raise SDKError("The workbench switched documents or revisions. Check the reference again.",
                               code="STALE_WORKSPACE")
            self.window = target["window"]
            view = self._pipe.request("attach", target=target)
            if not isinstance(view, dict) or any(
                    not isinstance(target.get(key), str) or not target[key]
                    or view.get(key) != target[key] for key in ("document", "revision")):
                raise SDKError("The document or revision changed while connecting. Check it again.",
                               code="STALE_WORKSPACE")
            self._replace(view)
            self.referenced = ref
        except BaseException:
            self.close()
            raise

    def close(self) -> None:
        """Disconnect this attachment and end its experiments. The workbench stays open."""
        if self._client is not None:
            self._client._projects.discard(self)
            self._client = None
        super().close()

    @property
    def view(self) -> dict:
        """Workbench view and selection captured with this branch. referenced retains the
        original copied selection, if supplied.
        """
        return self._view["desktop"]

    def _accept(self, result):
        receipt = result.get("receipt") if isinstance(result, dict) else None
        if (not isinstance(receipt, dict) or receipt.get("state") not in ("unchanged", "applied")
                or (receipt["state"] == "applied" and
                    (not isinstance(receipt.get("revision"), str) or not receipt["revision"]))
                or not isinstance(receipt.get("saved"), bool)
                or not isinstance(receipt.get("dirty"), bool)):
            self.close()
            raise SDKError("Could not verify the edit receipt. Check the workbench and do not submit the edit again.",
                           code="PROTOCOL")
        # A confirmed commit stays confirmed even if refreshing its branch
        # fails. Never bind this handle to another opening or revision.
        if (result.get("detached") or not result.get("desktop") or result.get("document") != self.document
                or result.get("revision") != receipt.get("revision", self.revision)):
            self.close()
            return dict(receipt, detached=True)
        self._replace(result)
        return receipt

    def replace(self, xml: str, *, title: str = "修改电路") -> dict:
        """Commit complete .circ text as one undoable desktop edit. Inspect saved and dirty
        in the receipt. Pass its optional change to Client.change() to look back later.
        A detached receipt requires reconnecting, never resubmitting.
        """
        if not isinstance(xml, str):
            raise TypeError("Provide the .circ file contents as text.")
        return self._accept(self._request("replace", xml=xml, title=title))

    def picture(
        self, path: str | PathLike[str], *, circuit: Circuit | str | None = None, row: Row | None = None,
    ) -> dict:
        """Write a new PNG, optionally verifying and showing a measured Vectors row."""
        return self._picture(path, circuit, row)

    def signals(self, ids: list[str] | tuple[str, ...] | None = None, *, offset: int = 0) -> dict:
        """Read a page of component signals without advancing the desktop clock. Separate
        requests can see different frames. Use sample() for a coherent set.
        """
        return self._request("signals", ids=ids, offset=offset)

    def sample(self, ids: list[str] | tuple[str, ...] | None = None) -> dict:
        """Read up to 2048 live components from one desktop frame. Use simulate() for a
        separate, controllable experiment from power-on.
        """
        return self._request("signals", ids=ids, complete=True)

    def outline(self, circuit: str | None = None, *, json: bool = True) -> dict | str:
        """Summarize the selected circuit as structured data or as text with json=False."""
        return self._request("outline", circuit=circuit, json=json)


def _references(args):
    keys = _ids(args.text)
    if args.image is not None and len(keys) != 1:
        raise SDKError("Specify one reference when saving an image.", code="AMBIGUOUS")
    rows = []
    with Client() as client:
        for key in keys:
            try:
                rows.append(client.reference(key, image=args.image))
            except SDKError as exc:
                rows.append(dict(id=key, error=dict(code=exc.code, message=str(exc))))
    if args.json:
        print(json.dumps(rows[0] if len(rows) == 1 else rows, ensure_ascii=False))
    else:
        for row in rows:
            tag = "VL#" + row["id"]
            if "error" in row:
                print(tag, row["error"]["code"], row["error"]["message"])
                continue
            if row.get("kind") == "change":
                print(tag, "Change", row["label"], "| Compare versions with vibelogisim live change", tag)
                continue
            print(tag, "Copied", row["label"], "|", _STATUS[row["status"]])
            if "image" in row:
                print(row["image"] or "No image was captured.")
    if any("error" in row for row in rows):
        return 2


def _live(args):
    if args.action == "change":
        with Client() as client:
            data = client.change(args.text, circuit=args.circuit)
        if args.json:
            print(json.dumps(data, ensure_ascii=False))
        else:
            print(data["label"], "| VL#" + data["id"])
            print("Changed in this edit", ", ".join(data["changedCircuits"]) or "none")
            print("Changed since this edit", ", ".join(data["currentChangedCircuits"]) or "none")
            for key, label in (("before", "Before"), ("after", "After"), ("current", "Current")):
                print(label, data[key]["revision"])
                if args.circuit:
                    print(data[key]["xml"] or "Circuit missing from this version.")
        return
    if args.action == "list":
        rows = windows()
        if args.json:
            print(json.dumps(rows, ensure_ascii=False))
        elif not rows:
            print("No workspaces are available.")
        else:
            for row in rows:
                print(row["window"], repr(row["path"] or row["name"]), repr(row["circuit"]))
        return
    with Project.attach(args.file, window=args.window) as doc:
        if args.action == "inspect":
            data = doc.outline(args.circuit, json=args.json)
            if not args.json:
                print(data, end="")
                return
            data.update(view=doc.view, dirty=doc.dirty, document=doc.document, window=doc.window)
        else:
            data = doc.picture(args.path, circuit=args.circuit)
            if not args.json:
                print(repr(args.path))
                return
        print(json.dumps(data, ensure_ascii=False))


def add_commands(commands):
    live = commands.add_parser("live", help="Work with a circuit open in the desktop app")
    actions = live.add_subparsers(title="actions", metavar="ACTION", dest="action", required=True)
    copied = actions.add_parser("reference", help="Look up selections and edits in the order copied")
    copied.add_argument("text", metavar="TEXT", help="Copied text or a single VL# identifier")
    copied.add_argument("--image", metavar="OUT.png", help="Save the image captured with one reference to a new file")
    copied.add_argument("--json", action="store_true", help="Print the result as JSON")
    copied.set_defaults(handler=_references)
    change = actions.add_parser("change", help="Compare the circuit before an edit, after it and now")
    change.add_argument("text", metavar="TEXT", help="Copied change or a single VL# identifier")
    change.add_argument("--circuit", help="Include the XML for this circuit in all three versions")
    change.add_argument("--json", action="store_true", help="Print the result as JSON")
    change.set_defaults(handler=_live)
    for name, help_text in [("list", "List accessible windows"), ("inspect", "Inspect a circuit, including unsaved edits"),
                            ("render", "Save the current circuit as a PNG")]:
        parser = actions.add_parser(name, help=help_text)
        if name == "render":
            parser.add_argument("path", metavar="PICTURE.png")
        if name != "list":
            target = parser.add_mutually_exclusive_group()
            target.add_argument("--file", help="Match an open document by path")
            target.add_argument("--window", help="Use a window ID from live list")
            parser.add_argument("--circuit", help="Name of the circuit to use")
        parser.add_argument("--json", action="store_true", help="Print the result as JSON")
        parser.set_defaults(handler=_live)
    return actions
