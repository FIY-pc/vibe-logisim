"""The desktop binding may address terminals but cannot upload synthetic components."""
import threading
import unittest
from types import SimpleNamespace

from vibelogisim import SDKError
from vibelogisim._snapshot import DesktopSnapshot


def terminal(index, direction, x, net):
    return {"index": index, "direction": direction, "location": {"x": x, "y": 20},
            "width": 1, "netBits": [{"bit": 0, "netId": net}]}


def part(key, name, x, *ends, passive=""):
    return {"componentId": key, "factoryClass": passive, "factoryName": name,
            "location": {"x": x, "y": 20}, "ends": list(ends)}


class Peer:
    """Separate the grant, document revision and preview cursor."""
    def __init__(self):
        self._proc = SimpleNamespace(stdin=SimpleNamespace(closed=False))
        self._lock = threading.RLock()
        self._closed = False
        self._serial = 0
        self.actions = []
        self.stale = self.swap_page = False
        self.gate = part("g", "NOT Gate", 70, terminal(0, "output", 70, "q"),
                         terminal(1, "input", 50, "d"))
        self.source = part("d", "Pin", 10, terminal(0, "output", 10, "d"))
        self.gate["ends"][1]["wholeSource"] = {"component": "d", "port": 0}
        self.wire = part("s", "Splitter", 30, terminal(0, "inout", 30, "d"),
                         passive="com.cburch.logisim.circuit.SplitterFactory")

    def _call(self, tool, **params):
        self._serial += 1
        if self.stale:
            raise SDKError("expired", code="STALE")
        page = dict(circuit="main", next=None, snapshot="page", widthIncompatibilities=0)
        if tool == "inspect_circuit":
            items = [{"id": p["componentId"], "part": p["factoryName"], "location": p["location"],
                      "kind": "component", "origin": "builtIn", "subcircuit": False, "attributes": {}}
                     for p in (self.source, self.wire, self.gate)]
            return dict(page, scope="scope", revision="original", document="source", dependencies="libs",
                        main="main", circuits=["main"], items=items, dirty=True)
        if tool == "inspect_ports":
            return dict(page, items=[self.source, self.wire, self.gate])
        assert tool == "run_experiment" and params["scope"] == "scope"
        cmd = params["action"]
        self.actions.append(cmd)
        if cmd["op"] == "fragment":
            self.preview = f"preview-{self._serial}"
            self.revision = "stimulus" if cmd["pins"] else "selection"
            return dict(page, snapshot=self.preview, revision=self.revision, items=[self.gate],
                        next=2 if cmd["pins"] else None)
        if cmd["op"] == "page":
            assert cmd["fragment"] == self.preview and cmd["offset"] == 2
            return dict(page, snapshot=self.preview, revision="wrong" if self.swap_page else self.revision,
                        items=[part("free", "Pin", 50, terminal(0, "output", 50, "d"))])
        if cmd["op"] == "start":
            assert cmd["fragment"] == self.preview
            assert cmd["drives"] == {"A": "free"}
        if cmd["op"] == "stop":
            return dict(run=cmd["run"], stopped=True)
        return dict(run="run", engine="compatibility", signals={"Y": "1"}, ticks=0,
                    revision="stimulus")


class DesktopFragmentTests(unittest.TestCase):
    def test_terminal_ids_only_and_per_run_revision(self):
        desk = Peer()
        with DesktopSnapshot(desk) as doc:
            c = doc.main
            g = c.one("NOT Gate")
            self.assertEqual(g.inputs[0].source.component.id, "d")
            self.assertEqual([r.port.component.id for r in c.one("Pin").out.loads], ["g"])
            with self.assertRaises(SDKError) as missing:
                _ = g.bounds
            self.assertEqual(missing.exception.code, "UNAVAILABLE")
            part = c.fragment(g)
            self.assertEqual(part.inputs[0].outside_drivers[0].port.component.id, "d")
            with part.simulate(drives={"A": g.inputs[0]}, observe={"Y": g.out}) as run:
                self.assertEqual(run.set(A=0).read("Y"), 1)
                self.assertEqual(run.revision, "stimulus")
                self.assertEqual(doc.revision, "original")
            pin = next(a for a in desk.actions if a.get("pins"))
            self.assertEqual(pin, {"op": "fragment", "circuit": "main", "keep": ["g"],
                                   "pins": [{"component": "g", "port": 1}]})
            self.assertEqual(desk.actions[-1], {"op": "stop", "run": "run"})

    def test_abort_if_preview_changes_mid_page_or_grant_expires(self):
        for swap in (True, False):
            desk = Peer()
            with DesktopSnapshot(desk) as doc:
                g = doc.main.one("NOT Gate")
                part = doc.main.fragment(g)
                desk.swap_page, desk.stale = swap, not swap
                with self.assertRaises(SDKError) as caught:
                    part.simulate(drives={"A": g.inputs[0]}, observe={"Y": g.out})
                self.assertEqual(caught.exception.code, "STALE")
                self.assertNotIn("start", [a["op"] for a in desk.actions])
