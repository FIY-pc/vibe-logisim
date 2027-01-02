"""Offline combinations that would be destructive to guess in a real desktop."""
import base64
from contextlib import redirect_stdout
from io import StringIO
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import Mock, call, patch

from vibelogisim import Client, Project, SDKError
from vibelogisim.__main__ import main
from vibelogisim.live import _select


class DesktopTarget(TestCase):
    def test_live_queries_distinguish_process_denial_from_no_visible_window(self):
        denied = SDKError("当前进程无权连接本机工作台。", code="ACCESS_DENIED")
        with patch.dict(os.environ, {"VIBE_WORKSPACE_CONNECTION": "test"}):
            for args, request in (
                (["list"], call("windows")),
                (["inspect"], call("windows")),
                (["reference", "VL#c0ffee123abc"], call("reference", id="c0ffee123abc", image=False)),
            ):
                with self.subTest(args=args), patch("vibelogisim.live.Pipe") as child:
                    pipe = child.return_value
                    pipe.request.side_effect = denied
                    with redirect_stdout(StringIO()) as out:
                        self.assertEqual(main(["live", *args, "--json"]), 2)
                    self.assertEqual(json.loads(out.getvalue())["error"],
                                     dict(code=denied.code, message=str(denied)))
                    child.assert_called_once_with(desktop=True)
                    self.assertEqual(pipe.request.call_args_list, [request])
            with patch("vibelogisim.live.Pipe") as child:
                child.return_value.request.return_value = []
                with redirect_stdout(StringIO()) as out:
                    self.assertIsNone(main(["live", "list", "--json"]))
                self.assertEqual(json.loads(out.getvalue()), [])
                with self.assertRaises(SDKError) as missing:
                    Project.attach()
                self.assertEqual(missing.exception.code, "NOT_FOUND")
                self.assertIn("Assistant settings", str(missing.exception))

    def test_window_attach_verifies_opening_even_without_reference(self):
        target = dict(document="one", window="w", revision="same", path=None)
        for changed in (dict(document="two"), dict(revision="new")):
            with self.subTest(changed=changed), patch("vibelogisim.live.Pipe") as child:
                pipe = child.return_value
                pipe.request.side_effect = [[target], dict(target, **changed)]
                with self.assertRaises(SDKError) as error:
                    Project.attach(window="w")
                self.assertEqual(error.exception.code, "STALE_WORKSPACE")
                pipe.close.assert_called_once_with()

    def test_equal_titles_and_revisions_do_not_identify_a_window(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "电路.circ"
            a = dict(window="a", path=str(path), document="A", revision="same")
            b = dict(a, window="b", document="B")
            for choice in (None, path):
                with self.assertRaises(SDKError) as error:
                    _select([a, b], choice, None)
                self.assertEqual(error.exception.code, "AMBIGUOUS")
            self.assertEqual(_select([a, b], path, "b"), b)
            with self.assertRaises(SDKError) as error:
                _select([a, b], path.with_name("other.circ"), "b")
            self.assertEqual(error.exception.code, "NOT_FOUND")
            self.assertEqual(_select([dict(b, path=None)], None, "b")["document"], "B")

    def test_attach_never_reopens_a_file_after_permission_or_target_changes(self):
        with patch("vibelogisim.live.Pipe") as child:
            pipe = child.return_value
            target = dict(document="d", window="h", path=None, dirty=True)
            for reason in ("ACCESS_DENIED", "STALE_WORKSPACE"):
                pipe.request.side_effect = [[target], SDKError("unavailable", code=reason)]
                with self.assertRaises(SDKError) as error:
                    Project.attach(window="h")
                self.assertEqual(error.exception.code, reason)
                child.assert_called_once_with(desktop=True)
                pipe.request.assert_called_with("attach", target=target)
                pipe.close.assert_called_once_with()
                child.reset_mock()


class DesktopLocation(TestCase):
    url = "http://127.0.0.1:39127/#" + "0123456789abcdef" * 2

    def setUp(self):
        backend = patch("vibelogisim.live.Pipe")
        self.addCleanup(backend.stop)
        self.child = backend.start()
        self.client = Client()
        self.addCleanup(self.client.close)

    def attach(self, name):
        def part(key, y):
            return dict(id=key, location=dict(x=90, y=y), library=None, name="Cell", attributes={})

        wire = {"id": "w1", "from": dict(x=60, y=80), "to": dict(x=280, y=80)}
        pin = dict(id="pin", location=wire["from"], library="builtIn", name="Pin",
                   attributes=dict(label="A"))
        main = dict(name="main", components=[part("left", 80), part("right", 160)], wires=[])
        cell = dict(name="Cell", components=[pin], wires=[wire])
        target = dict(document=name, window=name, revision="same", path=None)
        view = dict(target, main="main", dependencies="same", circuits=[main, cell])
        pipe = self.child.return_value = Mock()
        pipe.request.side_effect = [[target], view]
        doc = self.client.attach(window=name)
        pipe.request.side_effect = None
        pipe.request.reset_mock()
        return doc, view, pipe

    def test_location_is_passive_and_show_is_a_separate_explicit_operation(self):
        doc, _, pipe = self.attach("one")
        self.child.assert_called_once_with(desktop=True)
        c = doc.main.component("right").inside
        wire, = c.wires
        part = c.pin("A")
        pin = dict(index=0, direction="output", location=dict(x=60, y=80), width=1)
        pipe.request.return_value = dict(circuit=c.name, widthIncompatibilities=[],
                                         components=[dict(componentId=part.id, ends=[pin])])
        out = part.out
        pipe.request.reset_mock()
        pipe.request.return_value = dict(url=self.url)
        self.assertEqual(self.client.location(wire, part, mark=out), self.url)
        focus = dict(root="main", instance=["right"], items=[
            dict(kind="wire", id="w1"), dict(kind="component", id="pin"),
            dict(kind="port", id="pin", port=0, mark=True)])
        payload = dict(revision="same", draft=None, circuit="Cell", focus=focus)
        pipe.request.assert_called_once_with("location", **payload)
        self.assertEqual(self.client.show(wire, part, mark=out), self.url)
        pipe.request.assert_called_with("show", **payload)
        self.assertEqual(doc.revision, "same")

    def test_denied_edit_is_never_replayed_or_redirected(self):
        doc, _, pipe = self.attach("one")
        pipe.request.side_effect = SDKError("denied", code="ACCESS_DENIED")
        with self.assertRaises(SDKError) as error:
            doc.replace("xml")
        self.assertEqual(error.exception.code, "ACCESS_DENIED")
        pipe.request.assert_called_once()
        self.assertEqual(pipe.request.call_args.args[0], "replace")
        self.child.assert_called_once_with(desktop=True)

    def test_committed_edit_survives_loss_of_the_branch_and_is_never_retried(self):
        applied = dict(state="applied", revision="new", dirty=True, saved=False, change="VL#c0ffee123abc")
        for result in (dict(detached=True), dict(document="two", revision="new", desktop={"circuit":"main"})):
            with self.subTest(result=result):
                doc, _, pipe = self.attach("one")
                pipe.request.return_value = dict(result, receipt=applied)
                self.assertEqual(doc.replace("xml"), dict(applied, detached=True))
                with self.assertRaises(SDKError) as error:
                    doc.source()
                self.assertEqual(error.exception.code, "CLOSED")
                pipe.request.assert_called_once()
                pipe.close.assert_called_once_with()

    def test_rejects_mixed_instances_and_branches_before_moving_the_view(self):
        doc, view, pipe = self.attach("one")
        other, _, second = self.attach("two")
        right = doc.main.component("right").inside.wires[0]
        pipe.request.return_value = dict(id="draft", view=view)
        with Client() as stranger, doc.edit() as draft:
            pipe.request.reset_mock()
            for foreign in (doc.circuit("Cell").wires[0], doc.main.component("left").inside.wires[0],
                            other.main.component("right").inside.wires[0],
                            draft.main.component("right").inside.wires[0]):
                with self.subTest(foreign=foreign), self.assertRaises(SDKError) as error:
                    self.client.show(right, mark=foreign)
                self.assertEqual(error.exception.code, "REFERENCE")
            with self.assertRaises(SDKError):
                self.client.location(draft.main.component("right"))
            with self.assertRaises(SDKError):
                stranger.show(right)
            with self.assertRaises(ValueError):
                self.client.location()
            with self.assertRaises(TypeError):
                self.client.show("w1")
            pipe.request.assert_not_called()
            second.request.assert_not_called()
        doc.close()
        with self.assertRaises(SDKError) as error:
            self.client.location(right)
        self.assertEqual(error.exception.code, "CLOSED")

    def test_rejects_links_outside_the_local_destination_protocol(self):
        doc, _, pipe = self.attach("one")
        for url in (None, self.url + "?query", self.url.replace("39127", "65536"),
                    self.url.replace("127.0.0.1", "example.invalid"), self.url[:-1]):
            pipe.request.return_value = dict(url=url)
            with self.assertRaises(SDKError) as error:
                self.client.location(doc.main.component("left"))
            self.assertEqual(error.exception.code, "PROTOCOL")


class CopiedSelection(TestCase):
    key = "c0ffee123abc"
    text = "为什么〔主图 › Cout = 0 · VL#c0ffee123abc〕这里没有进位？"

    def setUp(self):
        backend = patch("vibelogisim.live.Pipe")
        self.addCleanup(backend.stop)
        self.child = backend.start()
        self.pipe = self.child.return_value
        self.source = dict(window="a", document="left", revision="same")
        self.ref = dict(self.source, id=self.key, status="current", root="主图", circuit="加法器",
                        instance=["c230_340"], selection=["w1"], bounds={}, label="Cout = 0",
                        items=[dict(id="w1")], sample={"value": 0})
        self.target = dict(self.source, path=None, circuit="主图", instance=[], selection=["w0"])
        self.view = dict(document="left", revision="same", dependencies=[], circuits=[],
                         desktop=dict(circuit="主图", instance=[], selection=["w0"]))

    def cli(self, *args, code=None):
        with redirect_stdout(StringIO()) as out:
            self.assertEqual(main(["live", "reference", *args]), code)
        return out.getvalue()

    def test_never_guesses_missing_truncated_or_multiple_ids(self):
        for bad in ("主图 › Cout = 0", "xVL#" + self.key, "VL#1234", "VL#" + self.key.upper(),
                    "VL#" + self.key + "0", "VL#" + self.key + "_1", "问 " + self.key,
                    self.text + " 和 VL#123"):
            with self.subTest(text=bad), self.assertRaises(SDKError):
                Project.reference(bad)
        pair = self.text + self.text
        with self.assertRaises(SDKError) as ambiguous:
            Project.attach(reference=pair)
        self.assertEqual(ambiguous.exception.code, "AMBIGUOUS")
        with self.assertRaises(ValueError):
            Project.attach("a.circ", reference=self.text)
        with self.assertRaises(ValueError):
            Project.attach(window="a", reference=self.text)
        result = json.loads(self.cli(pair, "--image", "out.png", "--json", code=2))
        self.assertEqual(result["error"]["code"], "AMBIGUOUS")
        self.child.assert_not_called()

    def test_copy_and_current_selection_are_independent_even_on_the_same_revision(self):
        other = dict(self.target, window="b", document="right")
        for text in (self.text, self.key, "VL#" + self.key, self.ref):
            self.pipe.request.side_effect = [dict(self.ref), [other, self.target], self.view]
            with Project.attach(reference=text) as doc:
                self.assertEqual(doc.window, "a")
                self.assertEqual(doc.referenced, self.ref)
                self.assertEqual(doc.view, self.view["desktop"])
            self.assertEqual(self.pipe.request.call_args_list, [
                call("reference", id=self.key, image=False),
                call("windows"), call("attach", target=self.target)])
            self.pipe.close.assert_called_once_with()
            self.pipe.reset_mock()

    def history(self):
        point = dict(self.source, id=self.key, entry="e1", label="增加输出", revision="r1",
                     kind="change", status="changed")
        summary = dict(id=self.key, kind="change", window="a", document="left", entry="e1", label="增加输出",
                       changedCircuits=["Cell"], currentChangedCircuits=["主图"],
                       before=dict(revision="r0"), after=dict(revision="r1"), current=dict(revision="same"))
        detail = dict(summary, circuit="Cell", before=dict(revision="r0", xml=None),
                      after=dict(revision="r1", xml='<circuit name="Cell"/>'),
                      current=dict(revision="same", xml='<circuit name="Cell"/>'))
        return point, summary, detail

    def test_change_summary_and_named_definition_can_only_attach_the_reviewed_current_version(self):
        point, summary, detail = self.history()
        branch = Mock()
        self.child.side_effect = [self.pipe, branch]
        self.pipe.request.side_effect = [summary, detail]
        branch.request.side_effect = [point, [self.target], self.view]
        with Client() as client:
            receipt = {"change": "VL#" + self.key}
            self.assertEqual(client.change(receipt["change"]), summary)
            reviewed = client.change(f"看一下〔增加输出 · {receipt['change']}〕", circuit="Cell")
            self.assertEqual(reviewed, detail)
            with client.attach(change=reviewed) as doc:
                self.assertEqual(doc.revision, "same")
                self.assertIsNone(doc.referenced)
        self.assertEqual(self.pipe.request.call_args_list, [
            call("change", id=self.key, circuit=None), call("change", id=self.key, circuit="Cell")])
        self.assertEqual(branch.request.call_args_list, [
            call("reference", id=self.key, image=False), call("windows"), call("attach", target=self.target)])

    def test_change_is_never_a_canvas_selection_or_permission_to_follow_a_switched_window(self):
        point, summary, _ = self.history()
        current = dict(point, revision="same", status="current")
        with Client() as client:
            with self.assertRaises(ValueError):
                client.attach(change=summary, window="a")
            with self.assertRaises(SDKError):
                client.change(self.text + self.text)
            self.child.assert_not_called()
            for value in (self.text, current):
                self.pipe.request.side_effect = [current]
                with self.assertRaises(SDKError) as error:
                    client.attach(reference=value)
                self.assertEqual(error.exception.code, "REFERENCE")
                self.pipe.request.assert_called_once()
                self.pipe.reset_mock()
            for responses in (
                [self.ref], [dict(point, status="inactive")], [dict(point, entry="redo")],
                [dict(point, revision="different")], [dict(point, document="other")],
                [point, [dict(self.target, revision="later")]],
                [point, [dict(self.target, document="other")]],
                [point, [self.target], dict(self.view, revision="later")],
            ):
                self.pipe.request.side_effect = responses
                with self.subTest(responses=responses), self.assertRaises(SDKError) as error:
                    client.attach(change=summary)
                self.assertEqual(error.exception.code, "STALE_WORKSPACE")
                self.assertEqual(self.pipe.request.call_count, len(responses))
                self.pipe.close.assert_called_once_with()
                self.pipe.reset_mock()

    def test_change_checks_the_requested_entry_and_circuit_without_retry(self):
        _, summary, detail = self.history()
        self.pipe.request.side_effect = [
            dict(summary, id="abcdef123456"), self.ref, dict(summary, current={}),
            detail, dict(detail, before=summary["before"]), dict(detail, circuit="Other"),
            SDKError("未找到改动", code="NOT_FOUND"),
        ]
        with Client() as client:
            for circuit in (None, None, None, None, "Cell", "Cell"):
                with self.assertRaises(SDKError) as error:
                    client.change(self.key, circuit=circuit)
                self.assertEqual(error.exception.code, "PROTOCOL")
            with self.assertRaises(SDKError) as missing:
                client.change(self.key)
            self.assertEqual(missing.exception.code, "NOT_FOUND")
        self.assertEqual(self.pipe.request.call_count, 7)

    def test_cli_tells_a_change_from_a_selection_and_fetches_xml_only_on_request(self):
        point, summary, detail = self.history()
        self.pipe.request.side_effect = [point, point, summary, detail]
        self.assertEqual(json.loads(self.cli(self.text, "--json")), point)
        self.assertIn("live change", self.cli(self.text))
        for options, expected in (([], summary), (["--circuit", "Cell"], detail)):
            with redirect_stdout(StringIO()) as out:
                self.assertIsNone(main(["live", "change", self.text, "--json", *options]))
            self.assertEqual(json.loads(out.getvalue()), expected)

    def test_client_reuses_discovery_without_ever_sending_queries_to_an_attachment(self):
        other = dict(self.target, window="b", document="right")
        windows = [self.target, other]
        a, b = Mock(), Mock()
        self.child.side_effect = [self.pipe, a, b]
        self.pipe.request.side_effect = [windows, self.ref, self.ref, windows]
        a.request.side_effect = [self.ref, windows, self.view]
        b.request.side_effect = [windows, dict(self.view, document="right"), "source"]
        with Client() as client:
            self.child.assert_not_called()
            self.assertEqual(client.windows(), windows)
            ref = client.reference(self.text)
            with client.attach(reference=ref) as left:
                right = client.attach(window="b")
                self.assertEqual(left.document, "left")
                self.assertEqual(right.document, "right")
                self.assertEqual(client.reference(self.text), ref)
                for name in ("save", "export", "undo", "redo"):
                    self.assertFalse(hasattr(left, name))
            a.close.assert_called_once_with()
            self.assertEqual(right.source(), "source")
            self.assertEqual(client.windows(), windows)
            self.assertEqual(self.child.call_args_list, [call(desktop=True)] * 3)
            self.assertEqual(a.request.call_args_list, [
                call("reference", id=self.key, image=False), call("windows"),
                call("attach", target=self.target)])
            self.assertEqual(self.pipe.request.call_args_list, [
                call("windows"), call("reference", id=self.key, image=False),
                call("reference", id=self.key, image=False), call("windows")])
            b.close.assert_not_called()
        client.close()
        for pipe in (self.pipe, a, b):
            pipe.close.assert_called_once_with()
        for action in (client.windows, client.attach, lambda: client.reference(self.text), right.source):
            with self.assertRaises(SDKError) as error:
                action()
            self.assertEqual(error.exception.code, "CLOSED")

    def test_broken_discovery_is_replaced_on_next_query_but_not_retried(self):
        next_pipe = Mock()
        self.child.side_effect = [self.pipe, next_pipe]
        self.pipe.request.side_effect = [SDKError("missing", code="NOT_FOUND"),
                                         SDKError("lost", code="BACKEND")]
        next_pipe.request.return_value = []
        with Client() as client:
            with self.assertRaises(SDKError):
                client.reference(self.text)
            self.pipe.close.assert_not_called()
            with self.assertRaises(SDKError):
                client.windows()
            self.pipe.close.assert_called_once_with()
            next_pipe.request.assert_not_called()
            self.assertEqual(client.windows(), [])
        next_pipe.close.assert_called_once_with()

    def test_client_cannot_retarget_after_a_grant_or_runtime_change(self):
        with Client() as client:
            for name in ("VIBE_WORKSPACE_CONNECTION", "LOCALAPPDATA" if os.name == "nt" else "HOME",
                         "VIBE_SDK_APP", "VIBE_SDK_BIN", "VIBE_WORKBENCH_RESOURCES"):
                with self.subTest(name=name), patch.dict(os.environ, {name: "different"}):
                    for action in (client.windows, client.attach):
                        with self.assertRaises(SDKError) as error:
                            action()
                        self.assertEqual(error.exception.code, "STALE_WORKSPACE")
        self.child.assert_not_called()

    def test_invalid_or_changed_source_never_retargets_another_document(self):
        for answers in (
            [SDKError("revoked", code="ACCESS_DENIED")],
            [dict(self.ref, id="bad")], [dict(self.ref, status="inactive")],
            [dict(self.ref, status="changed")], [dict(self.ref, status="unknown")],
            [dict(self.ref, window="different")],
            [self.ref, []], [self.ref, [self.target, self.target]],
            [self.ref, [dict(self.target, window="different")]],
            [self.ref, [dict(self.target, document="right")]],
            [self.ref, [dict(self.target, revision="new")]],
            [self.ref, [self.target], dict(self.view, document="right")],
            [self.ref, [self.target], dict(self.view, revision="new")],
        ):
            self.pipe.request.side_effect = answers
            with self.subTest(answers=answers), self.assertRaises(SDKError):
                Project.attach(reference=self.ref)
            self.assertEqual(self.pipe.request.call_count, len(answers))
            self.pipe.close.assert_called_once_with()
            self.pipe.reset_mock()

    def test_cli_preserves_order_repetitions_and_unavailable_positions(self):
        other = "123456789abc"
        old = dict(self.ref, id=other, status="changed")
        self.pipe.request.side_effect = [old, SDKError("expired", code="NOT_FOUND"), old]
        result = json.loads(self.cli(f"先VL#{other}再{self.text}最后VL#{other}", "--json", code=2))
        self.assertEqual([r["id"] for r in result], [other, self.key, other])
        self.assertEqual(result[1]["error"]["code"], "NOT_FOUND")
        self.assertEqual(result[2]["status"], "changed")
        self.assertEqual([c.kwargs["id"] for c in self.pipe.request.call_args_list],
                         [other, self.key, other])
        self.pipe.request.side_effect = [self.ref, old]
        self.assertEqual(json.loads(self.cli(self.text, "--json")), self.ref)
        self.assertIn("has changed", self.cli(other))

    def test_only_the_copied_image_is_saved_without_overwriting(self):
        png = b"\x89PNG\r\n\x1a\n"
        old = dict(self.ref, status="inactive")
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "这一次.png"
            self.pipe.request.side_effect = [old] + [
                dict(old, png=base64.b64encode(png).decode()) for _ in range(2)]
            self.assertIsNone(Project.reference(self.text, image=path)["image"])
            self.assertFalse(path.exists())
            result = json.loads(self.cli(self.key, "--image", str(path), "--json"))
            self.assertEqual(result, dict(old, image=str(path)))
            self.pipe.request.assert_called_with("reference", id=self.key, image=True)
            self.assertEqual(path.read_bytes(), png)
            path.write_bytes(b"original")
            with self.assertRaises(FileExistsError):
                Project.reference(self.key, image=path)
            self.assertEqual(path.read_bytes(), b"original")
