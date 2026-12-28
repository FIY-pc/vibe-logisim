"""Repeatability checks operate on whole trials and preserve their order."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from measurement import linux_policy, package_events, schedule, windows_power
from stability import check_directory, describe_repeats, probe, repeats
from tests.test_measurement import sample
from report import summarize


class Repeatability(unittest.TestCase):
    def test_power_policy_changes_with_mains_still_connected(self):
        rows = [dict(sample(n, e, 1_000_000_000), policy_before="epp=power", policy_after="epp=power")
                for n, e in schedule(6)]
        case = dict(scale=16, runs=rows)
        self.assertEqual(summarize("cpu", case, 6)["policy"], "epp=power")
        rows[0]["policy_before"] = "epp=performance"
        self.assertEqual(summarize("cpu", case, 6), {"status": "mixed-policy"})

    def test_linux_policies_across_allowed_cpus(self):
        with TemporaryDirectory() as path:
            root = Path(path)
            self.assertEqual(linux_policy(root, [1, 3]), "unknown")
            for cpu in (1, 3):
                folder = root / f"cpu{cpu}/cpufreq"
                folder.mkdir(parents=True)
                (folder / "energy_performance_preference").write_text("performance\n")
            self.assertEqual(linux_policy(root, [1, 3]), "epp=performance")
            (root / "cpu3/cpufreq/energy_performance_preference").write_text("power")
            self.assertEqual(linux_policy(root, [1, 3]), "epp=1xperformance,1xpower")

    def test_windows_supply_and_saver_are_separate(self):
        import ctypes

        def status(online, saver):
            def fill(pointer):
                # Byte offsets in SYSTEM_POWER_STATUS, including two intervening battery fields.
                buf = bytes([online, 2, 95, saver]) + bytes(8)
                ctypes.memmove(pointer, buf, len(buf))
                return 1
            return fill

        self.assertEqual(windows_power(status(1, 0)), ("ac", "battery-saver=off"))
        self.assertEqual(windows_power(status(0, 1)), ("battery", "battery-saver=on"))
        self.assertEqual(windows_power(status(255, 0)), ("unknown", "battery-saver=off"))
        self.assertEqual(windows_power(lambda _: 0), ("unknown", "unknown"))

    def test_package_event_is_a_warning_and_is_not_multiplied_by_core_count(self):
        with (TemporaryDirectory() as parent,
              patch("measurement.os.sched_getaffinity", return_value={2, 3}, create=True)):
            root = Path(parent)
            self.assertIsNone(package_events(root))
            for core in (2, 3):
                folder = root / f"cpu{core}/thermal_throttle"
                folder.mkdir(parents=True)
                (folder / "package_throttle_count").write_text("13\n")
            self.assertEqual(package_events(root), 13)
        rows = [dict(sample(i, "rust", 1_000_000_000), package_events_before=12, package_events_after=13)
                for i in range(6)]
        with redirect_stdout(StringIO()) as text:
            describe_repeats(rows, ("rust",))
        self.assertIn("thermal events", text.getvalue())
        self.assertIn("MAD 0.0%", text.getvalue())

    def test_only_compare_immediate_neighbors_of_the_same_engine(self):
        rows = [sample(n, engine, n * 1_000_000_000) for n, engine in schedule(6) if n]
        fast = repeats(rows, "rust")
        self.assertEqual(fast["neighbors"], 2)
        self.assertAlmostEqual(fast["max_neighbor_pct"], 50)
        self.assertAlmostEqual(fast["half_change_pct"], 150)
        old = repeats(rows, "compatibility")
        self.assertEqual(old["neighbors"], 3)
        self.assertAlmostEqual(old["max_neighbor_pct"], 100)

    def test_equal_mad_can_hide_an_outlier(self):
        rows = [sample(i, "rust", duration * 1_000_000_000)
                for i, duration in enumerate((4, 4, 4, 5, 4, 4))]
        result = repeats(rows, "rust")
        self.assertEqual(result["mad_pct"], 0)
        self.assertAlmostEqual(result["max_neighbor_pct"], 25)
        self.assertEqual(result["neighbors"], 5)

    def test_probe_keeps_warmup_checks_state_and_rejects_missing_rows(self):
        def trial(*args):
            return {key: value for key, value in sample(1, "rust", 1_000_000_000).items()
                    if key not in ("power_before", "power_after", "total_ns", "pair")}

        def snapshot(when):
            return {f"power_{when}": "ac", f"policy_{when}": "unknown"}

        with (TemporaryDirectory() as parent, patch("stability.installation", return_value=(None, None)),
              patch("stability.machine", return_value={"cpu": "cpu"}), patch("run.run", trial),
              patch("stability.conditions", snapshot), patch("run.conditions", snapshot),
              redirect_stdout(StringIO()),
              patch("run.time.monotonic_ns", side_effect=range(0, 28_000_000_000, 2_000_000_000))):
            root = Path(parent) / "sample"
            probe(None, root)
            path = root / "probe.json"
            data = json.loads(path.read_text())
            self.assertEqual(len(data["runs"]), 7)
            data["runs"][0].update(elapsed_ns=1_900_000_000)
            path.write_text(json.dumps(data))
            with redirect_stdout(StringIO()) as text:
                check_directory(root)
            self.assertIn("[1.000, 1.000]", text.getvalue())
            data["runs"][3]["power_after"] = "battery"
            path.write_text(json.dumps(data))
            with redirect_stdout(StringIO()) as text:
                check_directory(root)
            self.assertNotIn("MAD", text.getvalue())
            data["runs"][0]["final"]["done"] = 0
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "end state"):
                check_directory(root)
            data["runs"].pop(0)
            path.write_text(json.dumps(data))
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                check_directory(root)
