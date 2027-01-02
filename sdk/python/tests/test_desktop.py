import json
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import uuid4

from vibelogisim.desktop import Desktop
from vibelogisim.errors import SDKError


APP = Path(__file__).resolve().parent / "工作台 SDK.exe"
SNAPSHOT = "selection-1"
STALE = "电路或视图已改变，请重新调用 inspect_circuit。"
PENDING = "请先在工作台的外部连接中确认本次请求。"


def page(**overrides):
    return {
        "circuit": "main", "snapshot": SNAPSHOT, "revision": "draft", "dirty": True,
        "view": {"circuit": "main", "selection": ["w0"]}, "circuits": ["main", "sub"],
        "proposals": {"enabled": True, "pending": None, "last": None},
        "items": [{"id": "w0"}], "next": None,
        **overrides,
    }


class Adapter:
    """Scripted stdio replies. The only actual transport in the package is the app."""

    def __init__(self, *replies):
        self.replies = iter(replies)
        self.stdin = self.stdout = self
        self.requests = []
        self.stopped = False

    def write(self, line):
        self.requests.append(json.loads(line))

    def flush(self):
        pass

    def readline(self, limit):
        request = self.requests[-1]
        if request["method"] == "initialize":
            result = {"protocolVersion": "2025-11-25"}
        else:
            value = next(self.replies)
            if callable(value):
                value = value(request)
            if isinstance(value, bytes):
                return value
            if isinstance(value, str):
                result = {"isError": True, "content": [{"type": "text", "text": value}]}
            else:
                result = {"structuredContent": value}
        return json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": result}).encode() + b"\n"

    def kill(self):
        self.stopped = True

    def poll(self):
        return 0 if self.stopped else None

    def wait(self):
        assert self.stopped

    def close(self):
        pass

    @property
    def closed(self):
        return self.stopped

    @property
    def calls(self):
        return [r["params"] for r in self.requests if r["method"] == "tools/call"]


class DesktopTests(unittest.TestCase):
    def setUp(self):
        self.token = str(uuid4())
        proc = patch("vibelogisim.desktop.subprocess.Popen")
        self.launch = proc.start()
        self.addCleanup(proc.stop)

    def connect(self, *replies, **kwargs):
        self.adapter = Adapter(*replies)
        self.launch.return_value = self.adapter
        return Desktop.connect(APP, self.token, **kwargs)

    def assert_error(self, code, action):
        with self.assertRaises(SDKError) as caught:
            action()
        self.assertEqual(caught.exception.code, code)
        self.assertNotIn(self.token, str(caught.exception))

    def test_old_server_must_never_receive_a_private_patch(self):
        with self.connect(page(), page()) as desk:
            source = desk.inspect()
            self.assert_error("UNSUPPORTED", lambda: source.preview("试改", remove_wires=["w0"]))
            self.assert_error("UNSUPPORTED", lambda: source.preview_input(("x", 0), ("y", 0), reason="试改"))
            self.assertEqual([call["name"] for call in self.adapter.calls], ["inspect_circuit"] * 2)

    def test_private_patch_submits_once_and_cannot_target_the_live_desk(self):
        source, receipt, candidate = private_pages()
        pending = {"state": "pending", "circuit": "main", "id": "review"}
        with self.connect(page(), source, receipt, candidate,
                          dict(frame(), revision="v2"), dict(frame(ticks=323), revision="v2"), pending) as desk:
            original = desk.inspect()
            with original.preview_input(("x", 0), ("y", 0), reason="试改") as trial:
                self.assertEqual((trial.revision, trial.document), ("v2", "candidate:doc2"))
                self.assert_error("READ_ONLY", lambda: trial.show(trial.main.pin("Q")))
                self.assert_error("REFERENCE", lambda: original.propose(
                    "混用", attributes={trial.main.pin("Q"): {"label": "R"}}))
                with trial.simulate() as sim:
                    self.assertEqual(sim.tick(323).ticks, 323)
                    self.assertEqual(trial.propose(), pending)
                    self.assert_error("CLOSED", trial.propose)
                    self.assert_error("CLOSED", lambda: sim.tick())
        calls = self.adapter.calls
        self.assertEqual([c["name"] for c in calls[2:]], [
            "propose_edits", "inspect_circuit", "run_experiment", "run_experiment", "finish_preview"])
        self.assertIs(calls[2]["arguments"]["previewOnly"], True)
        for call in calls[3:]:
            self.assertEqual(call["arguments"]["candidate"], "private")
            if call["name"] == "run_experiment":
                self.assertEqual(call["arguments"]["scope"], "scope2")
        self.assertEqual(calls[-1]["arguments"], {"candidate": "private", "action": "submit"})

    def test_private_candidate_expires_without_masking_errors_or_submitting(self):
        source, receipt, candidate = private_pages()
        for cleanup in ({"state": "discarded"}, STALE, "文件、工程或依赖已改变，连接已关闭。"):
            with self.connect(page(), source, receipt, candidate, cleanup) as desk:
                with desk.inspect().preview("试改", remove_wires=["w0"]) as trial:
                    self.assertEqual(trial.revision, "v2")
                self.assert_error("CLOSED", trial.propose)
                self.assertEqual(self.adapter.calls[-1]["arguments"], {"candidate": "private", "action": "discard"})
        with self.connect(page(), source, receipt, candidate, "清理失败") as desk:
            with self.assertRaisesRegex(ValueError, "wrong timing"):
                with desk.inspect().preview("试改", remove_wires=["w0"]):
                    raise ValueError("wrong timing")

    def test_private_read_cannot_fall_back_to_the_source_or_a_different_candidate(self):
        source, receipt, candidate = private_pages()
        for mismatched in (source, dict(candidate, document="candidate:another"),
                           dict(candidate, dependencies="stale"), dict(candidate, scope="different")):
            with self.connect(page(), source, receipt, mismatched, STALE) as desk:
                self.assert_error("STALE", lambda: desk.inspect().preview("试改", remove_wires=["w0"]))
                self.assertEqual(self.adapter.calls[-1]["arguments"], {"candidate": "private", "action": "discard"})
                self.assertEqual(len(self.adapter.calls), 5)

    def test_pairs_and_waits_for_approval_before_returning(self):
        with patch("vibelogisim.desktop.time.sleep"), self.connect(PENDING, page(), page()) as desk:
            self.assertTrue(desk.inspect().dirty)
            args, kwargs = self.launch.call_args
            self.assertEqual(args[0], [str(APP), "--mcp", self.token])
            self.assertFalse(kwargs.get("shell"))
            self.assertEqual(kwargs["stderr"], subprocess.DEVNULL)
            self.assertNotIn(self.token, str(self.adapter.args))
            self.assertNotIn(self.token, str(self.adapter.requests))
            self.assertEqual(self.adapter.requests[1]["method"], "notifications/initialized")
            self.assertEqual(self.adapter.calls[:2], [
                {"name": "inspect_circuit", "arguments": {"limit": 1}},
            ] * 2)
        self.assertTrue(self.adapter.stopped)
        self.assert_error("DISCONNECTED", desk.inspect)

    def test_known_desktop_replies_use_english_but_preserve_unknown_details(self):
        for message, code, phrase in [
            (PENDING, "APPROVAL_PENDING", "Approve this request"),
            (STALE, "STALE", "desk.inspect()"),
            ("文件、工程或依赖已改变，连接已关闭。", "DISCONNECTED", "dependencies changed"),
            ("连接已关闭，请从工作台重新连接。", "DISCONNECTED", "Reconnect from the workbench"),
            ("电路「计数器」不可读", "DESKTOP_REJECTED", "电路「计数器」不可读"),
        ]:
            with self.subTest(message=message), self.connect(page(), message) as desk:
                with self.assertRaises(SDKError) as failure:
                    desk.inspect()
                self.assertEqual(failure.exception.code, code)
                self.assertIn(phrase, str(failure.exception))
                self.assertEqual(len(self.adapter.calls), 2)

    def test_denied_expired_and_unknown_responses_fail_closed(self):
        for result, code in [(PENDING, "APPROVAL_TIMEOUT"), (b"", "DISCONNECTED"),
                             ("已拒绝", "DESKTOP_REJECTED"), (b'{"id":99}', "PROTOCOL"),
                             ({}, "PROTOCOL"), (b'invalid', "PROTOCOL")]:
            with self.subTest(code=code):
                self.assert_error(code, lambda: self.connect(result, approval_timeout=0))
                self.assertTrue(self.adapter.stopped)
                self.assertEqual(len(self.adapter.calls), 1)

    def test_untrusted_commands_are_not_executed(self):
        self.assert_error("INVALID_ARGUMENT", lambda: Desktop.connect("relative", self.token))
        self.assert_error("INVALID_ARGUMENT", lambda: Desktop.connect(APP, self.token + " --other"))
        self.launch.assert_not_called()
        self.launch.side_effect = OSError(self.token)
        self.assert_error("DESKTOP_START", lambda: Desktop.connect(APP, self.token))

    def test_paging_and_diagnostics_keep_the_original_snapshot(self):
        answer = {"snapshot": SNAPSHOT, "circuit": "main"}
        frame = {"snapshot": SNAPSHOT, "available": False}
        with self.connect(page(), page(next=1), page(items=[{"id": "w1"}]),
                          answer, frame, answer, answer) as desk:
            p = desk.inspect(limit=1)
            self.assertEqual(p.view["selection"], ["w0"])
            self.assertEqual(p.all_items(), [{"id": "w0"}, {"id": "w1"}])
            p.connections(["w0"])
            self.assertFalse(p.signals()["available"])
            p.check_vectors([{"inputs": {"A": 1}}])
            p.check_timing({"ticks": 1, "watches": [{"component": "C", "port": 0}]})
            calls = self.adapter.calls[2:]
            self.assertEqual([c["name"] for c in calls], [
                "inspect_circuit", "trace_connections", "read_signals", "check_vectors", "check_timing",
            ])
            self.assertEqual(calls[0]["arguments"]["offset"], 1)
            for call in calls:
                self.assertEqual(call["arguments"]["snapshot"], SNAPSHOT)
                if call["name"] != "read_signals":
                    self.assertEqual(call["arguments"]["circuit"], "main")

    def test_old_page_never_silently_retargets(self):
        with self.connect(page(), page(), STALE, page(snapshot="new")) as desk:
            p = desk.inspect()
            self.assert_error("STALE", p.connections)
            self.assertEqual(len(self.adapter.calls), 3)
            self.assert_error("PROTOCOL", p.signals)

    def test_proposal_needs_visible_page_and_permission(self):
        with self.connect(page(), page(circuit="sub"),
                          page(proposals={"enabled": False, "pending": None}),
                          page(proposals={"enabled": True, "pending": "waiting"})) as desk:
            hidden = desk.inspect("sub")
            self.assert_error("REVIEW_DISABLED", lambda: hidden.propose("改线"))
            self.assert_error("REVIEW_DISABLED", lambda: desk.inspect().propose("改线"))
            self.assert_error("REVIEW_PENDING", lambda: desk.inspect().propose("改线"))
            self.assertEqual({c["name"] for c in self.adapter.calls}, {"inspect_circuit"})

    def test_proposal_stays_pending_and_is_never_replayed(self):
        receipt = {"state": "pending", "circuit": "main", "id": "one"}
        with self.connect(page(), page(), receipt, b"") as desk:
            p = desk.inspect()
            edit = {"reason": "绕开标注", "remove_wires": ["w0"], "wires": [[[0, 0], [10, 0]]]}
            self.assertEqual(p.propose(**edit), receipt)
            args = self.adapter.calls[-1]["arguments"]
            self.assertEqual(args["snapshot"], SNAPSHOT)
            self.assertEqual(args["removeWires"], ["w0"])
            self.assertNotIn("circuit", args)
            self.assert_error("DISCONNECTED", lambda: p.propose(**edit))
            self.assertTrue(self.adapter.stopped)
            self.assertEqual([c["name"] for c in self.adapter.calls[2:]], ["propose_edits"] * 2)
            self.launch.assert_called_once()

    def test_proposal_can_address_checked_components(self):
        visible = snapshot_page(view={"circuit": "main"}, items=[pin("a", "A")])
        receipt = {"state": "pending", "circuit": "main", "id": "one"}
        with self.connect(page(), visible, snapshot_page("cell"), visible, receipt) as desk:
            with desk.snapshot() as doc:
                pin_a = doc.main.pin("A")
                p = desk.inspect()
                edit = {pin_a: {"label": "Input"}}
                self.assertEqual(p.propose("改名", attributes=edit), receipt)
                sent = self.adapter.calls[-1]["arguments"]
                self.assertEqual(sent["attributes"], [{"component": "a", "values": {"label": "Input"}}])
                with self.assertRaises(TypeError):
                    p.propose("改名", attributes={"a": {"label": "Input"}})
            self.assert_error("CLOSED", lambda: p.propose("改名", attributes=edit))

    def test_replace_input_accepts_bound_ports_and_explicit_page_addresses(self):
        visible = snapshot_page(view={"circuit": "main"}, items=[pin("a", "A"), pin("y", "Y", output=True)])
        ends = ports([("a", [end(0, "out", "a")]), ("y", [end(0, "in", "old") | {"direction": "input"}])])
        receipt = {"state": "pending", "circuit": "main", "id": "one"}
        with self.connect(page(), visible, snapshot_page("cell"), ends, visible, receipt) as desk:
            with desk.snapshot() as doc:
                driver, receiver = doc.main.pin("A").out, doc.main.pin("Y")[0]
                p = desk.inspect()
                self.assertEqual(p.replace_input(receiver, driver, reason="改接"), receipt)
                sent = self.adapter.calls[-1]["arguments"]
                self.assertEqual(sent["replaceInput"], {
                    "source": {"component": "a", "port": 0}, "target": {"component": "y", "port": 0},
                })
                self.assertEqual(sent["snapshot"], "main-token")
            self.assert_error("CLOSED", lambda: p.replace_input(receiver, driver, reason="改接"))
        with self.connect(page(), page(), receipt) as desk:
            self.assertEqual(desk.inspect().replace_input(("y", 0), ("a", 0), reason="改接"), receipt)
            self.assertEqual(self.adapter.calls[-1]["arguments"]["replaceInput"], sent["replaceInput"])

    def test_replace_input_rejects_reused_ids_before_proposing(self):
        data = snapshot_page(view={"circuit": "main"}, items=[pin("a", "A")])
        ends = ports([("a", [end(0, "out", "a")])])
        changes = [{"scope": "new"}, {"revision": "next"}, {"document": "another"},
                   {"dependencies": "different"}, {"snapshot": "another-token"}]
        with self.connect(page(), data, snapshot_page("cell"), ends, *(data | c for c in changes)) as desk:
            with desk.snapshot() as doc:
                driver = doc.main.pin("A").out
                for change in changes:
                    p = desk.inspect()
                    with self.subTest(change=change):
                        self.assert_error("STALE", lambda: p.replace_input(("y", 0), driver, reason="改接"))
                        self.assert_error("STALE", lambda: p.propose(
                            "改名", attributes={driver.component: {"label": "B"}}))
                self.assertNotIn("propose_edits", {c["name"] for c in self.adapter.calls})
                with self.connect(page(), data) as other:
                    p = other.inspect()
                    self.assert_error("REFERENCE", lambda: p.replace_input(("y", 0), driver, reason="改接"))

    def test_replace_input_uses_definitions_not_observation_paths(self):
        top = snapshot_page(items=[part("u", "cell", subcircuit=True)])
        cell = snapshot_page("cell", items=[pin("a", "A")])
        ends = ports([("a", [end(0, "out", "a")])]) | {"circuit": "cell", "snapshot": "cell-token"}
        with self.connect(page(), top, cell, ends, cell, top) as desk, desk.snapshot() as doc:
            driver = doc.main.one("cell").inside.pin("A").out
            p = desk.inspect()
            self.assert_error("REFERENCE", lambda: p.replace_input(("y", 0), driver, reason="改接"))
            driver = doc.circuit("cell").pin("A").out
            p = desk.inspect("main")
            self.assert_error("REFERENCE", lambda: p.replace_input(("y", 0), driver, reason="改接"))

    def test_snapshot_shares_document_api_but_starts_at_file_main(self):
        # The visible definition is inside a reused memory. The top still owns the input.
        visible = snapshot_page("cell", items=[pin("q", "Q", output=True)])
        unit = part("u", "cell", subcircuit=True)
        button = part("b", "Button",
                      buttonDefinition=json.dumps({"key": "ArrowUp", "label": "Go"}))
        top = snapshot_page(items=[unit], next=1)
        more = snapshot_page(items=[button, pin("y", "Y", output=True)])
        start = frame()
        with self.connect(page(), visible, top, more, start, frame(ticks=323, q="1"),
                          stopped()) as desk, desk.snapshot() as game:
            self.assertEqual(self.adapter.calls[2]["arguments"]["circuit"], "main")
            self.assertEqual(self.adapter.calls[3]["arguments"]["snapshot"], "main-token")
            self.assertTrue(game.dirty)
            self.assertIsNone(game.path)
            self.assert_error("READ_ONLY", lambda: game.libraries)
            self.assert_error("READ_ONLY", lambda: game.main.symbol)
            self.assert_error("UNAVAILABLE", lambda: game.main.picture("picture.png"))
            self.assertEqual(game.main.name, "main")
            child = game.main.one("cell").inside
            control = game.main.one("Button", key="ArrowUp")
            self.assertEqual(control.label, "Go")
            with game.simulate(drives={"start": control}, observe={"Q": child.pin("Q")}) as sim:
                self.assertEqual(sim.read("Q"), 0)
                hit = sim.until_change("Q", limit=3000)
                self.assertEqual((hit.ticks, hit.read("Q")), (323, 1))
            calls = self.adapter.calls[4:]
            self.assertEqual([x["name"] for x in calls], ["run_experiment"] * 3)
            self.assertEqual([x["arguments"]["scope"] for x in calls], ["scope"] * 3)
            self.assertEqual(calls[0]["arguments"]["action"], {
                "op": "start", "circuit": "main", "engine": "auto",
                "drives": {"start": "b"},
                "observe": {"Q": {"component": "q", "port": 0, "path": ["u"]}},
            })
            self.assertEqual(calls[1]["arguments"]["action"],
                             {"op": "until", "run": "r1", "signal": "Q", "limit": 3000})
            self.assertEqual(calls[2]["arguments"]["action"], {"op": "stop", "run": "r1"})
            self.assert_error("READ_ONLY", lambda: control.update(label="changed"))
            self.assert_error("READ_ONLY", lambda: game.main.input("X", (60, 100)))
            self.assert_error("READ_ONLY", lambda: game.main.connect((0, 0), (100, 0)))
        self.assert_error("CLOSED", lambda: game.main.components)

    def test_snapshot_reads_buses_across_component_and_port_page_boundaries(self):
        parts = [part("u", "cell", subcircuit=True), pin("y", "Q", output=True)]
        data = snapshot_page(items=parts)
        first = ports([("u", [end(0, "D", "n2"), end(1, "Clock", "n1")])], following=2)
        more = ports([("u", [end(2, "Q", "n0")]), ("y", [end(0, "out", "n0")])])
        with self.connect(page(), data, snapshot_page("cell"), first, more) as desk, desk.snapshot() as doc:
            c = doc.main
            q = c.pin("Q")[0]
            found = c.adjacent(q).one()
            self.assertEqual(found.kind, "cell")
            self.assertEqual([p.role for p in found.ports], ["D", "Clock", "Q"])
            self.assertTrue(c.same_net(q, found["Q"]))
            self.assertEqual({b.port.component.id for b in q[0].contacts}, {"u", "y"})
            self.assertFalse(c.width_errors)
            self.assertEqual(len(self.adapter.calls), 5)
            self.assertEqual(self.adapter.calls[-1]["arguments"]["offset"], 2)

    def test_width_conflict_points_continue_over_port_pages(self):
        points = [{"location": {"x": 10, "y": 20}, "width": w} for w in (1, 4)]
        first, last = ports([], following=1), ports([])
        for page_data, point in zip((first, last), points):
            page_data["widthIncompatibilities"] = 1
            page_data["items"] = [{"widthConflict": 0, "points": [point]}]
        with self.connect(page(), snapshot_page(), snapshot_page("cell"), first, last) as desk:
            with desk.snapshot() as doc:
                self.assertEqual(doc.main.width_errors, [{"points": points}])

    def test_snapshot_rejects_mixed_pages_and_earlier_app(self):
        for bad in ({"scope": "next"}, {"revision": "new"}, {"document": "copy"},
                    {"dependencies": "reloaded"}):
            with self.subTest(bad=bad), self.connect(page(), snapshot_page(), snapshot_page("cell", **bad)) as desk:
                self.assert_error("STALE", desk.snapshot)
        with self.connect(page(), snapshot_page(items=[pin("a", "A")], next=1),
                          snapshot_page(scope="changed")) as desk:
            self.assert_error("STALE", desk.snapshot)
        with self.connect(page(), page()) as desk:
            self.assert_error("PROTOCOL", desk.snapshot)

    def test_snapshot_invalidates_the_run_when_the_user_edits(self):
        with self.connect(page(), snapshot_page(), snapshot_page("cell"), frame(), STALE) as desk:
            with desk.snapshot() as doc, doc.simulate(observe={}) as sim:
                self.assert_error("STALE", lambda: sim.tick())
                self.assert_error("CLOSED", lambda: sim.tick())
            self.assertEqual(len(self.adapter.calls), 5)

    def test_snapshot_reads_device_state_from_its_own_run(self):
        doc_page = snapshot_page(items=[part("chip", "RAM"), pin("q", "Q", output=True)])
        reading = dict(run="r1", revision="draft", ticks=0, engine="compatibility",
                       supported=True, values=[0, 253])
        with self.connect(page(), doc_page, snapshot_page("cell"), frame(), reading, stopped()) as desk:
            with desk.snapshot() as doc, doc.simulate() as s:
                self.assertEqual(s.memory(doc.main.component("chip"), 4, 2), (0, 253))
                self.assertEqual(self.adapter.calls[-1]["arguments"]["action"]["target"],
                                 dict(kind="memory", component="chip", path=[], offset=4, count=2))

    def test_snapshot_replay_preserves_input_order_and_origin_without_access_tokens(self):
        doc_page = snapshot_page(items=[pin("d", "D"), pin("c", "Clock"), pin("q", "Q", output=True)])
        contact = ports([("q", [end(0, "Q", "q-bus")])])
        with self.connect(page(), doc_page, snapshot_page("cell"), frame(), frame(), frame(),
                          frame(q="1001"), stopped(), contact, frame("r2"), frame("r2"), frame("r2"),
                          frame("r2", q="1001"), stopped("r2")) as desk, desk.snapshot() as doc:
            with doc.simulate() as sim:
                sim.set(D=6, Clock=0)
                sim.set(Clock=1)
                failure = sim.set(D=9).failure("Q", expected=6)
            evidence = json.loads(failure.to_json())
            self.assertEqual((evidence["document"], evidence["dependencies"]), ("doc", "deps"))
            self.assertNotIn("scope", evidence)
            self.assertNotEqual(evidence["run"], "r1")
            self.assertEqual(failure.port(doc).component.id, "q")
            sample = failure.replay(doc, limit=0)
            self.assertEqual((sample.ticks, sample.read("Q")), (0, 9))
            actions = [c["arguments"]["action"] for c in self.adapter.calls if c["name"] == "run_experiment"]
            self.assertEqual([a["values"] for a in actions if a["op"] == "set"],
                             [{"D": 6, "Clock": 0}, {"Clock": 1}, {"D": 9}] * 2)

    def test_show_offers_the_exact_instance_and_terminal_from_a_failure(self):
        root = snapshot_page(items=[part("copy", "cell", subcircuit=True)])
        cell = snapshot_page("cell", items=[pin("q", "Q", output=True)], portSnapshot="stable")
        contact = dict(ports([("q", [end(0, "Q", "q-bus")])]), circuit="cell", snapshot="stable")
        with self.connect(page(), root, cell, contact, frame(), frame(ticks=1), stopped(),
                          {"offered": True}, {"offered": True}, {"offered": True}) as desk, desk.snapshot() as doc:
            part_q = doc.main.component("copy").inside.component("q")
            with doc.simulate(observe={"Q": part_q[0]}) as sim:
                failure = sim.tick().failure("Q", expected=1)
            self.assert_error("REFERENCE", lambda: doc.show("copy"))
            self.assert_error("INVALID_ARGUMENT", lambda: doc.show(part_q, message="a\nb"))
            doc.show(failure)
            doc.show(part_q)
            from vibelogisim import CircuitTest, Vectors
            vectors = Vectors([{"inputs": {}, "expected": {"Q": 1}}])
            with self.assertRaises(ValueError):
                doc.show(part_q, cases=CircuitTest("main", vectors))
            doc.show(part_q, cases=vectors)
            self.assertEqual(self.adapter.calls[3]["arguments"]["snapshot"], "stable")
            actions = [c["arguments"] for c in self.adapter.calls if c["name"] == "point_to"]
            self.assertEqual(actions[2], dict(actions[1], cases=vectors.to_list()))
            self.assertEqual(actions[1], {"scope": "scope", "root": "main", "path": ["copy"], "component": "q"})
            self.assertEqual(actions[0], dict(actions[1], port=0, message="T1 · Q = 0，预期 1"))

    def test_relay_named_timing_failure_from_a_read_only_snapshot(self):
        from vibelogisim import CircuitTest, Sequence
        design = snapshot_page(items=[pin("q", "Q", output=True)])
        contact = ports([("q", [dict(end(0, "Q", "bus"), direction="input")])])
        plan = CircuitTest("main", Sequence({"ticks": 2, "watches": [
            {"pin": "Q", "expected": [{"tick": 1, "value": 1}, {"tick": 2, "value": 0}]}
        ]}))
        initial = dict(frame(), clocked=True, signals={"q:0": "0"})
        with self.connect(page(), design, snapshot_page("cell"), contact, initial,
                          dict(initial, ticks=1), dict(initial, ticks=2), stopped(),
                          {"offered": True}) as desk, desk.snapshot() as doc:
            report = plan.check(doc)
            doc.show(report)
            last = self.adapter.calls[-1]
            self.assertEqual(last["name"], "point_to")
            self.assertEqual(last["arguments"]["component"], "q")
            case = last["arguments"]["cases"]
            self.assertEqual(case["ticks"], 1)
            self.assertEqual(case["watches"], [{"pin":"Q", "expected":[{"tick":1, "value":1}]}])

    def test_snapshot_port_invalidation_also_stops_active_experiments(self):
        data = snapshot_page(items=[pin("q", "Q", output=True)])
        with self.connect(page(), data, snapshot_page("cell"), frame(), STALE) as desk:
            with desk.snapshot() as doc, doc.simulate() as sim:
                self.assert_error("STALE", lambda: doc.main.pin("Q")[0])
                self.assert_error("CLOSED", lambda: sim.set(D=0))

    def test_snapshot_rejects_a_mismatched_start_frame_and_stops_it(self):
        with self.connect(page(), snapshot_page(), snapshot_page("cell"),
                          frame() | {"revision": "other"}, stopped()) as desk:
            with desk.snapshot() as doc:
                self.assert_error("PROTOCOL", doc.simulate)
            self.assertEqual(self.adapter.calls[-1]["arguments"]["action"], {"op": "stop", "run": "r1"})

    def test_snapshot_closing_stops_outstanding_runs_and_leaves_connection_open(self):
        def stop_reply(request):
            return stopped(request["params"]["arguments"]["action"]["run"])

        with self.connect(page(), snapshot_page(), snapshot_page("cell"), frame(), frame(run="r2"),
                          stop_reply, stop_reply, page()) as desk:
            with desk.snapshot() as doc:
                doc.simulate()
                doc.simulate("cell", engine="compatibility")
            self.assertEqual(self.adapter.calls[4]["arguments"]["action"]["circuit"], "cell")
            self.assertEqual({x["arguments"]["action"]["run"] for x in self.adapter.calls[5:]},
                             {"r1", "r2"})
            self.assertTrue(desk.inspect().dirty)

    def test_snapshot_cleanup_does_not_mask_primary_failure(self):
        with self.connect(page(), snapshot_page(), snapshot_page("cell"), frame(), "失效") as desk:
            with self.assertRaisesRegex(ValueError, "Q17"):
                with desk.snapshot() as doc:
                    doc.simulate()
                    raise ValueError("Q17")


def snapshot_page(name="main", **overrides):
    return dict(page(), circuits=["main", "cell"], main="main", document="doc", dependencies="deps", scope="scope",
                circuit=name, snapshot=f"{name}-token",
                view={"circuit": "cell", "selection": []}, items=[]) | overrides


def private_pages():
    source = snapshot_page(circuits=["main"], view={"circuit": "main", "selection": []},
                           proposals={"previewOnly": True, "enabled": True, "pending": None})
    receipt = {"state": "private", "id": "private", "circuit": "main", "document": "candidate:doc2",
               "scope": "scope2", "revision": "v2"}
    candidate = dict(source, document="candidate:doc2", scope="scope2", revision="v2", snapshot="other",
                     items=[pin("q", "Q", output=True)])
    return source, receipt, candidate


def part(uid, name, *, subcircuit=False, **attrs):
    return {"id": uid, "part": name, "kind": "component", "subcircuit": subcircuit,
            "origin": "local" if subcircuit else "builtIn",
            "location": {"x": 10, "y": 20}, "attributes": attrs}


def pin(uid, label, output=False):
    return part(uid, "Pin", label=label, output=str(output).lower())


def end(index, role, net):
    return {"index": index, "semanticRole": role, "location": {"x": 10, "y": 20},
            "direction": "output", "width": 1, "netBits": [{"bit": 0, "netId": net}]}


def ports(entries, following=None):
    return {"circuit": "main", "snapshot": "main-token", "widthIncompatibilities": 0,
            "next": following, "items": [{"componentId": uid, "ends": ends} for uid, ends in entries]}


def frame(run="r1", ticks=0, q="0"):
    return {"run": run, "engine": "compatibility", "ticks": ticks, "signals": {"Q": q},
            "revision": "draft"}


def stopped(run="r1"):
    return {"run": run, "stopped": True}
