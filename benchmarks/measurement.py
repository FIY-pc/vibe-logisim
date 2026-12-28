"""Common timing and pairing rules for the desktop and SDK workloads."""
from hashlib import sha256
from itertools import groupby
import os
from pathlib import Path
import sys
import time

from workloads import cache, cpu


CASES = {"cpu": cpu, "cache": cache, "desktop": cpu}
ENGINES = ("rust", "compatibility")
# The same chunk boundaries apply to both SDK engines, including the last tick.
CHUNK = 8192
HZ = 8192
PERIOD_NS = 33_333_333
WINDOW = (1350, 900)


def checkpoints(ticks):
    # Prefixes of one trial, never additional independent observations.
    # Only use existing SDK batch boundaries. No extra reads on the circuit.
    return tuple(n * CHUNK for n in (1, 8, 16, 32, 64, 128) if n * CHUNK < ticks - 1)


def power_source(root=Path("/sys/class/power_supply")):
    """Best effort on Linux. Do not infer mains power from a missing battery."""
    try:
        sources = {p: (p / "type").read_text().strip() for p in root.iterdir() if (p / "type").exists()}
        if any((p / "online").read_text().strip() == "1" for p, kind in sources.items() if kind == "Mains"):
            return "ac"
        for p, kind in sources.items():
            if kind == "Battery" and (p / "status").read_text().strip() == "Discharging":
                return "battery"
    except OSError:
        pass
    return "unknown"


def linux_policy(root=Path("/sys/devices/system/cpu"), cpus=None):
    """Read the requested preference, not the instantaneous frequency or governor name."""
    if cpus is None:
        cpus = sorted(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else [0]
    values = []
    for cpu in cpus:
        try:
            mode = (root / f"cpu{cpu}/cpufreq/energy_performance_preference").read_text().strip()
        except OSError:
            mode = ""
        values.append(mode or "unknown")
    if not values or set(values) == {"unknown"}:
        return "unknown"
    if len(set(values)) == 1:
        return "epp=" + values[0]
    return "epp=" + ",".join(f"{len(list(group))}x{mode}" for mode, group in groupby(values))


def windows_power(get_status=None):
    """SYSTEM_POWER_STATUS supplies AC and Battery Saver, not the active CPU frequency."""
    import ctypes

    class Status(ctypes.Structure):
        _fields_ = [("ac", ctypes.c_ubyte), ("flags", ctypes.c_ubyte),
                    ("percent", ctypes.c_ubyte), ("saver", ctypes.c_ubyte),
                    ("remaining", ctypes.c_uint32), ("full", ctypes.c_uint32)]

    status = Status()
    try:
        query = get_status or ctypes.windll.kernel32.GetSystemPowerStatus
        if query(ctypes.byref(status)):
            return ({0: "battery", 1: "ac"}.get(status.ac, "unknown"),
                    {0: "battery-saver=off", 1: "battery-saver=on"}.get(status.saver, "unknown"))
    except (OSError, AttributeError):
        pass
    return "unknown", "unknown"


def package_events(root=Path("/sys/devices/system/cpu")):
    # Linux broadcasts a package event to each CPU in that package. Sample
    # just the first allowed CPU and never attribute an event to a process.
    cpu = min(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else 0
    try:
        counter = root / f"cpu{cpu}/thermal_throttle/package_throttle_count"
        return int(counter.read_text())
    except (OSError, ValueError):
        return None


def conditions(when):
    source, policy = "unknown", "unknown"
    if sys.platform == "win32":
        source, policy = windows_power()
    elif sys.platform.startswith("linux"):
        source, policy = power_source(), linux_policy()
    try:
        load = os.getloadavg()[0] if hasattr(os, "getloadavg") else None
    except OSError:
        load = None
    events = package_events() if sys.platform.startswith("linux") else None
    return {f"power_{when}": source, f"policy_{when}": policy, f"load_{when}": load,
            f"package_events_{when}": events}


def changed_conditions(rows):
    for field in ("power", "policy"):
        states = {r.get(field + suffix) for r in rows for suffix in ("_before", "_after")}
        if len(states) > 1:
            return "mixed-" + field
    return None


def digest(path: Path):
    h = sha256()
    with path.open("rb") as stream:
        for piece in iter(lambda: stream.read(1 << 20), b""):
            h.update(piece)
    return h.hexdigest()


def schedule(pairs: int):
    # Pair zero is always recorded and never scored. Balance which engine goes
    # first in the scored pairs, even if the machine slows down over time.
    for pair in range(pairs + 1):
        for engine in ENGINES if pair % 2 else reversed(ENGINES):
            yield pair, engine


def stamp():
    # On Linux a suspended computer can advance the wall clock without
    # advancing the monotonic clock. Neither duration is representative.
    return time.perf_counter_ns(), time.time_ns()


def elapsed(start, stop):
    ns = stop[0] - start[0]
    drift = stop[1] - start[1] - ns
    if ns <= 0 or abs(drift) > 500_000_000:
        raise RuntimeError(f"Clock discontinuity: {ns} ns, wall difference {drift} ns")
    return dict(elapsed_ns=ns, wall_difference_ns=drift)
