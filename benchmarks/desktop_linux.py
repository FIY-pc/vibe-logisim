"""Time an injected Space key event to a complete CPU display on a private X server.

Only run via run.py. AT-SPI locates controls before and after the timed interval.
During the interval read pixels from the framebuffer, never a simulation callback.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time

from measurement import HZ, PERIOD_NS, WINDOW, elapsed, stamp
from workloads import cpu


DARK, LIT = b"\x1c\x29\x43", b"\x13\xd5\xbb"
IDLE, DONE = b"\x50\x30\x4a", b"\xff\x6b\x19"


def x(*args):
    return subprocess.check_output(["xdotool", *map(str, args)], timeout=40, text=True).strip()


def find(node, needle, role=None):
    kind = node.get_role_name()
    if role is None or kind == role:
        name = node.get_name()
        if not name and kind == "section" and "Text" in node.get_interfaces():
            name = A.Text.get_text(node, 0, -1)
        if needle.fullmatch(name or ""):
            return node, name
    for i in range(node.get_child_count()):
        child = node.get_child_at_index(i)
        if child and (match := find(child, needle, role)):
            return match


def wait(label, role=None):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            if match := find(A.get_desktop(0), re.compile(label), role):
                return match
        except GLib.Error:  # A popover closed while traversing it.
            pass
        time.sleep(0.12)
    raise TimeoutError(f"Did not find {label}")


def click(label, role=None):
    node, _ = wait(label, role)
    box = A.Component.get_extents(node, A.CoordType.SCREEN)
    # WebKit can include menu shadows in the reported height.
    x("mousemove", box.x + box.width // 2, box.y + min(14, box.height // 2),
      "sleep", ".09", "click", "1")
    time.sleep(0.18)


def engine_name():
    _, label = wait(r"本次仿真使用(高速|新版|原版)引擎")
    return "compatibility" if "原版" in label else "rust"


def setup(pid, requested):
    window = x("search", "--sync", "--onlyvisible", "--all",
               "--pid", pid, "--name", "Vibe Logisim").splitlines()[-1]
    x("windowmove", window, 0, 0, "windowsize", window, *WINDOW,
      "windowraise", window, "windowfocus", "--sync", window, "mousemove", 1400, 920)
    wait("放置输入引脚")
    if requested == "compatibility":
        click("仿真")
        click("仿真引擎…", "menu item")
        click("原版", "radio button")
        click("应用", "button")
    click("时钟调速", "combo box")
    click(f"上限 {HZ:,} tick/s", "toggle button")
    x("key", "Escape")
    click("时钟调速", "combo box")
    field, _ = wait("时钟上限", "entry")
    cap = A.Text.get_text(field, 0, -1)
    if cap != str(HZ):
        raise AssertionError(f"Clock setting not confirmed: {cap!r}")
    x("key", "Escape")
    click("启动仿真")
    wait("时钟暂停", "status bar")
    if engine_name() != requested:
        raise AssertionError("Unexpected engine at startup")
    click("操作输入")
    x("mousemove", 777, 830, "click", 1, "mousemove", 1400, 930)


def grab(rect):
    frame = Gdk.pixbuf_get_from_window(Gdk.get_default_root_window(), *rect)
    if frame is None or frame.get_n_channels() != 3:
        raise RuntimeError("Expected a 24-bit X11 framebuffer")
    return frame


def locate(frame):
    """Find the blank display and idle lamp once, independent of zoom."""
    pixels, stride = frame.get_pixels(), frame.get_rowstride()
    # The two renderers can leave different grid lines between cells.
    # Locate the first and last solid interiors rather than one solid row.
    run = DARK * 6
    start = pixels.find(run)
    if start < 0:
        raise ValueError("No blank display")
    top = start // stride
    bottom = pixels.rfind(run) // stride
    rows = [pixels[y * stride:(y + 1) * stride] for y in range(top, bottom + 1)]
    left = min(row.find(run) for row in rows if run in row) // 3
    size = max(row.rfind(run) for row in rows) // 3 + 6 - left
    if size < 128 or abs(bottom + 1 - top - size) > 3:
        raise ValueError("Cannot locate square display")
    pitch = size / 16
    # The lamp centre is 135 diagram units left of the display's left edge.
    lamp = round(left - 13.5 * pitch), round(top + 4 * pitch)
    if not pixels.startswith(IDLE, lamp[1] * stride + lamp[0] * 3):
        raise ValueError("Idle lamp not visible")
    rect = (lamp[0] - 2, top, left + size - lamp[0] + 2, size)
    return rect, (2, lamp[1] - top), left - rect[0], pitch


def decode(frame, lamp, left, pitch):
    data, stride = frame.get_pixels(), frame.get_rowstride()

    def get(col, row):
        offset = row * stride + 3 * col
        return data[offset:offset + 3]

    led = get(*lamp)
    if led not in (IDLE, DONE):
        raise ValueError("Lamp obscured")
    points = [int((i + 0.5) * pitch) for i in range(16)]
    words = []
    for x_pos in points:
        word = 0
        for y_pos in points:
            bit = get(left + x_pos, y_pos)
            if bit not in (DARK, LIT):
                raise ValueError("Matrix obscured")
            word = (word << 1) | (bit == LIT)
        words.append(word)
    return int(led == DONE), words


def measure(goal, rect, *layout):
    previous = maximum = samples = released = changed = 0
    start = stamp()
    try:
        x("keydown", "space")
        pressed = time.perf_counter_ns() - start[0]
        while True:
            frame = grab(rect)
            end = stamp()
            ns = end[0] - start[0]
            lit, words = decode(frame, *layout)
            maximum = max(maximum, ns - previous)
            samples += 1
            if not changed and any(words):
                changed = ns
            if lit:
                if words != goal["columns"] or not released:
                    raise AssertionError(f"Unexpected completion frame at {ns} ns: {words}")
                break
            if not released and changed and ns > 250_000_000:
                x("keyup", "space")
                released = ns
            if not changed and ns > 15_000_000_000:
                raise RuntimeError("Space did not start the processor")
            previous = ns
            delay = end[0] + PERIOD_NS - time.perf_counter_ns()
            if delay > 0:
                time.sleep(delay / 1e9)
    finally:
        if not released:
            x("keyup", "space")
    return dict(**elapsed(start, end), previous_ns=previous, first_change_ns=changed,
                key_down_ns=pressed, release_ns=released, samples=samples, max_gap_ns=maximum,
                sample_period_ns=PERIOD_NS, final=dict(columns=words, done=lit))


def trial(pid, scale, requested):
    goal = cpu.expected(scale)
    setup(pid, requested)
    deadline = time.monotonic() + 8
    while True:
        try:
            rect, *layout = locate(grab((0, 0, *WINDOW)))
            break
        except ValueError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.1)
    x("key", "ctrl+k")
    wait("时钟运行", "status bar")
    if decode(grab(rect), *layout) != (0, [0] * 16):
        raise AssertionError("Circuit changed before Space")
    result = measure(goal, rect, *layout)
    x("key", "ctrl+k")
    wait("时钟暂停", "status bar")
    actual = engine_name()
    if actual != requested or decode(grab(rect), *layout) != (1, goal["columns"]):
        raise AssertionError("Engine or finished display changed after completion")
    # AT-SPI can already say "paused" while the X server still displays
    # the previous toolbar. Keep the screenshot outside the timed interval.
    previous = None
    for _ in range(25):
        time.sleep(0.08)
        screen = grab((0, 0, *WINDOW))
        bar = screen.get_pixels()[:screen.get_rowstride() * 48]
        if bar == previous:
            break
        previous = bar
    if decode(screen.new_subpixbuf(*rect), *layout) != (1, goal["columns"]):
        raise AssertionError("Display changed while waiting for the paused toolbar")
    screen.savev("final.png", "png", [], [])
    click("仿真")
    _, header = wait(r"时钟暂停 · \d+ tick · (高速|新版|原版)引擎", "section")
    paused = int(re.search(r"\d+", header).group())
    if paused < goal["ticks"]:
        raise AssertionError("Display finished before the CPU could halt")
    return dict(result, engine=actual, target_hz=HZ, window=list(WINDOW), paused_at=paused)


if __name__ == "__main__":
    # Never direct X input or screen reads at the user's own desktop.
    if (not os.environ.get("DISPLAY") or os.environ.get("DISPLAY") == os.environ.get("PARENT_DISPLAY")
            or Path.cwd() != Path.home() or not Path("isolated").is_file()):
        raise SystemExit("Use the isolated desktop runner")
    import gi
    gi.require_version("Atspi", "2.0")
    gi.require_version("Gdk", "3.0")
    from gi.repository import Atspi as A, Gdk, GLib
    if not Gdk.get_default_root_window():
        raise SystemExit("Cannot connect to isolated X server")
    A.init()
    A.set_timeout(1500, 10000)
    app, path, scale, request = sys.argv[1:]
    process = subprocess.Popen([app, "--open-circuit", path], stdout=subprocess.DEVNULL)
    try:
        result = trial(process.pid, int(scale), request)
        Path("trial.json").write_text(json.dumps(result), encoding="utf-8")
    except Exception:
        grab((0, 0, *WINDOW)).savev("failure.png", "png", [], [])
        raise
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        A.exit()
