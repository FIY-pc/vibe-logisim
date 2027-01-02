"""The source editor is the reference for the SDK's static panel checks."""
import json
import re
from pathlib import Path
import shutil
import subprocess
import unittest

from vibelogisim import Project, SDKError
from vibelogisim._display import validate


STUDIO = Path(__file__).resolve().parents[3] / "apps/workbench/src/display/studio"
PANEL = dict(version=1, size=[320, 180], update="live", layers=[],
             inputs=[dict(name="Q", width=8), dict(name="高位", width=1)],
             assets={"p": "tiles/点.png"})
TEXT = dict(id="caption", kind="text", x=10, y="高位", color="#AAbbcC", size=18,
            content='数 { Q[7:4] :s02d} {Q[0] ? "开" : "关"}')
IMAGE = dict(id="icon", kind="image", x=1, y=2, width=12, height=14, source="p")
SHAPE = dict(id="dot", kind="ellipse", x="Q", y=0, width="Q * 2", height=6,
             fill=dict(when="Q > 127", yes="#123456", no="none"))
GROUP = dict(id="group", kind="group", x=20, y=10, children=[TEXT, SHAPE, IMAGE])


def variants():
    yield PANEL
    yield dict(PANEL, layers=[GROUP])
    for key in PANEL:
        yield {k: v for k, v in PANEL.items() if k != key}
    for key, values in {
        "version": [None, True, "1", 1.0, 2],
        "vram": [None, {}],
        "size": [None, [], [1, 65535], [0, 1], [1, 65536], [1.2, 2], ["3", 2], [True, 2]],
        "screenId": ["", None, "-", "A" * 64, "A" * 65, "a_b", "a\n"],
        "screen": [None, [], {}, dict(x=0, y=0), dict(x=False, y=1, extent=40),
                   dict(x=-131070, y=131070, extent=65535), dict(x=0, y=-0.25, extent=40.01),
                   dict(x=0, y=131071, extent=40), dict(x=0, y=0, extent=39)],
        "update": [None, 1, "LIVE", {}, {"onChange": []}, {"onChange": "Q"}, {"onChange": "X"}],
        "inputs": [None, {}, [], [None], [{}], PANEL["inputs"] * 2],
        "assets": [None, [], {}, {"": "p"}, {"a": "../p", "1": "/foo"}],
        "layers": [None, {}, [None], [TEXT, GROUP], [GROUP, TEXT], [False, TEXT]],
    }.items():
        for value in values:
            yield dict(PANEL, **{key: value})
    for count in (64, 65):
        yield dict(PANEL, inputs=[dict(name=f"I{i}", width=32) for i in range(count)])
    for width in (0, 1, True, "2", 1.1, 32, 33):
        yield dict(PANEL, inputs=[dict(name="Q", width=width)])
    for name in (None, 41, "", "_", "1Q", "Q1", "Q²", "ⅳ", "组合", "a\u0301", "µ", "constructor",
                 "__proto__", "x" * 64, "x" * 65, "𠮷" * 32, "𠮷" * 33, "\U00031350", "Q\U00011de0"):
        yield dict(PANEL, inputs=[dict(name=name, width=8)], layers=[dict(TEXT, x=name)])
    for path in (None, True, "", "a:b", "a\\b", ".hidden", "a/b.png", "../x", "/x", "x//y", "a/./b",
                 "x/", "a\nb", "a\x00b", "a\x1fb"):
        yield dict(PANEL, assets={"p": path}, layers=[IMAGE])

    for sample in (GROUP, SHAPE, TEXT, IMAGE):
        for key in sample:
            yield dict(PANEL, layers=[{k: v for k, v in sample.items() if k != key}])
    for base, fields in (
        (GROUP, dict(children=[[], None, [None], [{}], [GROUP], [IMAGE, IMAGE], [dict(TEXT, content="{Z}")]])),
        (TEXT, dict(id=[None, False, 0, 1, 1e-9, 1e-6, 1e17, [], {}, {"toString": 1}, "", " \ufeff"],
                    name=[None, 42, ""],
                    visible=["Missing", "Q[1]"], anchor=["center", "top", "left", "right", "bottom", None, "bad"],
                    opacity=[None, "Q / 255"], angle=[[], 0], color=["#fff", "NONE", {}, None, SHAPE["fill"]],
                    size=[None, -5], bold=[None, True, 0], width=["unknown"])),
        (SHAPE, dict(kind=["line", "rect", "pie", 2], width=[False], height=[[]], radius=["1+"],
                     fill=["none", "white", dict(yes="none", no="#000000", when="Bad")],
                     stroke=["none", "#f00", SHAPE["fill"]], thickness=["+"], content=[False, "{Q:03x}"])),
        (IMAGE, dict(fit=["cover", "stretch", "contain", "fill", None], flipX=[1, True], flipY=[False, []],
                     pixelated=["yes", False], source=[None, {}, "missing", "constructor", "p",
                     dict(index="Q", frames=[]), dict(index="Z", frames={})], content=["{Missing}"])),
    ):
        for key, values in fields.items():
            for value in values:
                yield dict(PANEL, layers=[dict(base, **{key: value})])
    for frames in ({"0": None, "1": "p"}, {"0": False}, {"0": {}}, {"x": "p", "2": "bad"},
                   *({n: "p"} for n in ("0", "-1", "00", "1.0", "١", "9007199254740991", "9007199254740992"))):
        yield dict(PANEL, layers=[dict(IMAGE, source=dict(index="Q", frames=frames))])

    for expr in (
        None, False, 1.5, 2**53, 2**53 - 1, -2**53, "", " ", "\ufeffQ", "Q\u0085", "+", "-", ".", ".5",
        "0.25e+5", "1e999", "123.", "1e", "1 / 0", "1 ? 7 : Typo", "0 && Z", "Q ? 高位 : Q ? 1 : 2",
        "Q[7:0]", "Q[7]", "Q[0:7]", "Q[8]", "Q[01:0]", "Q[1:]", "Q[1", "Q[1.1]", "Q[-1]", "Q[１]",
        "1 + 2 * 3 == 7 && Q >= 4 || Q != 0", "!+-(高位)", "Q ? 1", "Q + 高位 : 3", "Q[", "Q++",
        "Q & 1", "Q | 1", "Q ** 2", "Q.valueOf()", "Q = 5", "Q + 𠮷", "Q 👀", "Q + (1", "Q +",
        " " * 4095 + "Q", " " * 4096 + "Q", "-" * 255 + "Q", "-" * 256 + "Q", "a" * 65,
    ):
        yield dict(PANEL, layers=[dict(TEXT, x=expr)])
    for template in (
        None, False, "", "Q", "{}", "{{Q}}", "{{{1/2}}}", "{", "}", "x }", "x {Q", "{Q:{X}}", "{Q + }",
        "👀 {Q} {X}", "{Q[0:7]}", "{ Q[3:0] :s02d}", "{Q:sX}", "{-Q:sX}", "{(Q):sd}", "{Q+1:s02d}",
        "{Q :s04b}", "{Q:sX} {Q:03o} {Q:b} {Q:x}", "{Q:0d}", "{Q:64X}", "{Q:65X}", "{Q:Z}", "{Q + {Q}}",
        "{Q ? Q[3:0] : 高位 :04b}", "{Q ? 1 : Q ? 2 : 3}", '{Q ? "开{Q}" : "关: \\"Q\\""}',
        '{Q ? "开" : 0}', r'{Q ? "\q" : "关"}', '{Q ? "开" : "关"}', "{Q ? 1}", "{Q ? 1 : 0:02x}",
    ):
        yield dict(PANEL, layers=[dict(TEXT, content=template)])


def studio_result(documents):
    # Use one process and pass only serialized data. The oracle is the actual
    # editor parser in this checkout, not a hand-maintained outcome table.
    script = """
import {parseDisplay} from './definition.ts';
import {readFileSync} from 'node:fs';
const samples = JSON.parse(readFileSync(0, 'utf8'));
process.stdout.write(JSON.stringify(samples.map(text => {
  try { parseDisplay(text); return null; }
  catch (e) { return e.message; }
})));
"""
    result = subprocess.run(["node", "--input-type=module", "-e", script], cwd=STUDIO,
                            input=json.dumps(documents), capture_output=True, encoding="utf-8", timeout=30)
    if result.returncode:
        raise AssertionError(result.stderr)
    return json.loads(result.stdout)


def editor_location(message):
    # Compare the first failing layer, member, field and UTF-16 offset across languages.
    fields = {"变色条件": "Color condition", "图号": "Frame index", "显示条件": "Visibility",
              "旋转": "Rotation", "不透明度": "Opacity", "字号": "Font size", "内容": "Content",
              "宽": "Width", "高": "Height", "圆角": "Corner radius", "线宽": "Stroke width",
              "未声明素材": "Undeclared asset", "输入名重复": "Duplicate input name",
              "需要工程内相对路径": "Use a project-relative path for asset"}
    message = re.sub(r"第 (\d+) 个字符，", r"Character \1 · ", message)
    context = message.split(" · ")[:-1]
    return [fields.get(part, part.replace("图层 ", "Layer ", 1).replace("成员 ", "Member ", 1))
            for part in context]


class PanelValidation(unittest.TestCase):
    @unittest.skipUnless(shutil.which("node"), "editor comparison requires Node.js")
    def test_matches_editor_acceptance_and_first_error(self):
        documents = [json.dumps(d, ensure_ascii=False) for d in variants()]
        expected = studio_result(documents)
        self.assertEqual(len(expected), len(documents))
        # The editor and SDK use different prose. Distinct editor diagnostics
        # must still map one-to-one to distinct SDK diagnostics and vice versa.
        by_editor, by_sdk = {}, {}
        for document, message in zip(documents, expected):
            with self.subTest(document=document):
                if message is None:
                    validate(document)
                else:
                    with self.assertRaises(SDKError) as error:
                        validate(document)
                    self.assertEqual(error.exception.code, "DISPLAY")
                    actual = str(error.exception)
                    self.assertEqual(actual.split(" · ")[:-1], editor_location(message))
                    self.assertEqual(by_editor.setdefault(message, actual), actual)
                    self.assertEqual(by_sdk.setdefault(actual, message), message)

    def test_group_error_names_the_member_and_keeps_previous_drawing(self):
        with Project.new() as project, project.edit() as draft:
            io = draft.main.peripherals
            display = io.display((300, 100), inputs={"Q": 8, "高位": 1},
                                 layers=[dict(GROUP, children=[TEXT, SHAPE])])
            before = draft.source()
            revision = draft.revision
            for changes, reason in [
                (dict(x="1 ? Q : Z"), "X · Character 9 · Undefined input Z"),
                (dict(content="👀 {Q[8]}"),
                 "Content · Character 8 · Q has width 8. Specify bits from high to low within that width."),
                (dict(content="{Q+1:s02d}"),
                 "Content · Character 2 · A signed value requires a single input name or bit slice."),
            ]:
                with self.subTest(changes=changes):
                    with self.assertRaises(SDKError) as error:
                        display.update_layer("caption", **changes)
                    self.assertEqual(error.exception.code, "DISPLAY")
                    self.assertEqual(str(error.exception), "Layer group · Member caption · " + reason)
                    self.assertEqual(draft.revision, revision)
                    self.assertEqual(draft.source(), before)
            display.update_layer("caption", content="{Q:s02d}")
            self.assertEqual(display.drawing["layers"][0]["children"][0]["content"], "{Q:s02d}")
