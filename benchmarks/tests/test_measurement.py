"""The harness must reject broken measurements even when final times look plausible."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from desktop_linux import DARK, DONE, IDLE, LIT, decode, locate
from headless import measure
from measurement import CHUNK, HZ, PERIOD_NS, WINDOW, checkpoints, elapsed, power_source, schedule
from report import summarize, verify_check, verify_trial
from run import stop_trial
from workloads import cpu


def sample(pair, engine, duration):
    goal = cpu.expected(16)
    return dict(pair=pair, engine=engine, final=goal, chunk_ticks=CHUNK, warmup_ticks=4 * CHUNK,
                power_before="ac", power_after="ac", total_ns=duration + 1_000_000_000,
                elapsed_ns=duration, wall_difference_ns=0,
                prefix_ns=[duration * tick // goal["ticks"] for tick in checkpoints(goal["ticks"])])


class Measurements(unittest.TestCase):
    def test_windows_timeout_only_stops_the_spawned_trial_tree(self):
        child = Mock(pid=724)
        child.poll.return_value = None
        with (patch("run.os.name", "nt"), patch.dict("run.os.environ", SystemRoot="system"),
              patch("run.subprocess.run") as kill):
            stop_trial(child)
            self.assertEqual(kill.call_args.args[0][1:], ["/PID", "724", "/T", "/F"])
            child.kill.assert_not_called()
            kill.side_effect = OSError
            stop_trial(child)
            child.kill.assert_called_once()
            child.poll.return_value = 1
            stop_trial(child)
            self.assertEqual(kill.call_count, 2)
            self.assertEqual(child.wait.call_count, 3)

    def setUp(self):
        self.rows = []
        for pair, engine in schedule(6):
            duration = pair or 200
            if engine == "compatibility":
                duration *= 3 if pair % 2 else 5
            self.rows.append(sample(pair, engine, duration * 1_000_000_000))
        self.case = dict(scale=16, runs=self.rows)

    def test_matched_pairs_exclude_warmup_and_keep_all_scored_runs(self):
        summary = summarize("cpu", self.case, 6)
        self.assertEqual(summary["rust"], dict(median_s=3.5, min_s=1, max_s=6, mad_pct=150 / 3.5,
                                               ticks_per_second=cpu.expected(16)["ticks"] / 3.5))
        ratios = summary["paired_ratios"]
        self.assertEqual((ratios["rust_first"], ratios["compatibility_first"]), (3, 5))
        self.assertEqual((ratios["median"], ratios["mad_pct"]), (4, 25))
        self.assertEqual([r["ticks"] for r in summary["prefixes"]], [8192, 65536, 131072])
        self.assertLess(summary["scored_s"], summary["total_s"])
        self.assertNotIn("ratio_of_medians", summarize("cpu", dict(scale=16, runs=self.rows[:2]), 0))

    def test_reject_wrong_order_and_incomplete_data(self):
        for n, rows in [(4, self.rows[:10]), (7, self.rows), (6, self.rows[:-1]),
                        (6, self.rows[:2] + self.rows[3:4] + self.rows[2:3] + self.rows[4:])]:
            with self.subTest(n=n, length=len(rows)), self.assertRaises(ValueError):
                summarize("cpu", dict(scale=16, runs=rows), n)
        for change in [dict(engine="rust"), dict(error="timeout"), dict(warmup_ticks=0),
                       dict(wall_difference_ns=900_000_000), dict(prefix_ns=[2, 2, 5]),
                       dict(final=dict(self.rows[0]["final"], columns=[1] * 16))]:
            bad = dict(self.rows[0], **change)
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify_trial("cpu", 16, "compatibility", bad)

    def test_failed_trace_or_missing_checks(self):
        goal = cpu.expected(1)
        good = dict(engine="rust", final=goal, held=dict(goal, ticks=goal["ticks"] + 64),
                    before=dict(goal, done=0, ticks=goal["ticks"] - 1), writes_checked=goal["writes"])
        verify_check("cpu", "auto", False, good)
        for patch in [dict(writes_checked=0), dict(before=goal), dict(engine="compatibility")]:
            with self.assertRaises(ValueError):
                verify_check("cpu", "auto", False, dict(good, **patch))

    def test_sample_cell_centres_with_or_without_grid_lines(self):
        class Frame:
            def __init__(self, width, height):
                self.stride = width * 3
                self.data = bytearray(self.stride * height)

            def put(self, x, y, color):
                offset = y * self.stride + 3 * x
                self.data[offset:offset + len(color)] = color

            def get_pixels(self):
                return bytes(self.data)

            def get_rowstride(self):
                return self.stride

        for grid in (0, 1):
            frame = Frame(340, 180)
            frame.put(25, 50, IDLE)
            for y in range(160):
                if grid and y % 10 == 9 and y < 159:
                    continue
                for x in range(16):
                    frame.put(160 + 10 * x, 10 + y, DARK * (10 - grid * (x != 15)))
            rect, lamp, left, pitch = locate(frame)
            x, y, w, h = rect
            crop = Frame(w, h)
            for i in range(h):
                offset = (y + i) * frame.stride + 3 * x
                crop.put(0, i, frame.data[offset:offset + 3 * w])
            self.assertEqual(decode(crop, lamp, left, pitch), (0, [0] * 16))
            crop.put(*lamp, DONE)
            crop.put(left + 5, 5, LIT)
            crop.put(left + 155, 155, LIT)
            self.assertEqual(decode(crop, lamp, left, pitch), (1, [32768] + [0] * 14 + [1]))
            crop.put(left + 155, 155, IDLE)
            with self.assertRaises(ValueError):
                decode(crop, lamp, left, pitch)

    def test_wrong_display_or_early_finish(self):
        goal = cpu.expected(8)
        good = dict(engine="rust", elapsed_ns=13_000_000_000, total_ns=15_000_000_000,
                    power_before="unknown", power_after="unknown", wall_difference_ns=7,
                    sample_period_ns=PERIOD_NS, window=list(WINDOW), paused_at=goal["ticks"],
                    previous_ns=12_980_000_000, first_change_ns=50_000_000, samples=380,
                    key_down_ns=10_000_000, release_ns=270_000_000, max_gap_ns=49_000_000,
                    final=dict(done=1, columns=goal["columns"]), target_hz=HZ)
        verify_trial("desktop", 8, "rust", good)
        for patch in [dict(paused_at=goal["ticks"] - 1), dict(target_hz=HZ // 2),
                      dict(final=dict(done=1, columns=[0] * 16)), dict(previous_ns=0),
                      dict(max_gap_ns=5), dict(sample_period_ns=10)]:
            with self.assertRaises(ValueError):
                verify_trial("desktop", 8, "rust", dict(good, **patch))

    def test_mixed_power_and_clocks(self):
        self.rows[2]["power_after"] = "battery"
        self.assertEqual(summarize("cpu", self.case, 6), {"status": "mixed-power"})
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(power_source(root), "unknown")
            (root / "charger").mkdir()
            (root / "charger/type").write_text("Mains\n")
            (root / "charger/online").write_text("1\n")
            self.assertEqual(power_source(root), "ac")
            (root / "charger/online").write_text("0\n")
            (root / "battery").mkdir()
            (root / "battery/type").write_text("Battery\n")
            (root / "battery/status").write_text("Discharging\n")
            self.assertEqual(power_source(root), "battery")
        with self.assertRaises(RuntimeError):
            elapsed((0, 0), (200_000_000, 4_200_000_000))

    def test_split_times_keep_the_same_batches_and_verify_the_last_edge(self):
        goal = 17 * CHUNK + 8

        class Sim:
            engine = "rust"

            def __init__(self):
                self.starts = []

            @staticmethod
            def expected(scale):
                return dict(ticks=goal, done=1)

            @contextmanager
            def session(self, path, engine):
                yield self

            def start(self, sim):
                self.ticks = 0
                self.starts.append([])

            def read(self, signal):
                done = int(self.ticks >= goal)
                if signal is self:
                    return dict(ticks=self.ticks, done=done)
                return done

            def tick(self, n=1):
                self.starts[-1].append(n)
                self.ticks += n
                return self

        sim = Sim()
        data = measure(sim, None, 1, "rust")
        self.assertEqual(sim.starts, [[CHUNK] * 4, [CHUNK] * 17 + [7, 1, 17]])
        self.assertEqual(len(data["prefix_ns"]), 3)


if __name__ == "__main__":
    unittest.main()
