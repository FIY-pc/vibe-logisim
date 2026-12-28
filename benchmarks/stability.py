"""Check repeatability with repeated runs of the same circuit, executable and engine."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
from statistics import median

from measurement import CASES, ENGINES, changed_conditions, checkpoints, conditions, digest
from report import distribution, require, verify, verify_trial
from run import HERE, SIZES, installation, machine, run_checked, save, source_digests


def repeats(rows, engine):
    """Keep consecutive identical-engine observations at AB|BA and BA|AB boundaries."""
    values = [r["elapsed_ns"] / 1e9 for r in rows if r["engine"] == engine]
    neighbors = [(x["elapsed_ns"], y["elapsed_ns"]) for x, y in zip(rows, rows[1:])
                 if x["engine"] == y["engine"] == engine]
    require(len(values) >= 6 and len(values) % 2 == 0 and neighbors, "Insufficient repetitions")
    middle = len(values) // 2
    change = 100 * (median(values[middle:]) / median(values[:middle]) - 1)
    return dict(**distribution(values), half_change_pct=change, neighbors=len(neighbors),
                max_neighbor_pct=100 * (max(max(a, b) / min(a, b) for a, b in neighbors) - 1))


def describe_repeats(rows, engines):
    print(f"Power: {rows[0]['power_before']}  Policy: {rows[0].get('policy_before', 'unknown')}")
    before = rows[0].get("package_events_before")
    after = rows[-1].get("package_events_after")
    if before is not None and after is not None and after > before:
        print("  CPU package thermal events detected during this series (host-wide, including setup).")
    for engine in engines:
        a = repeats(rows, engine)
        print(f"  {engine:14} {a['median_s']:.3f} s [{a['min_s']:.3f}, {a['max_s']:.3f}]  "
              f"MAD {a['mad_pct']:.1f}%  later vs earlier half {a['half_change_pct']:+.1f}%  "
              f"largest adjacent gap {a['max_neighbor_pct']:.1f}% ({a['neighbors']} comparisons)")


def check_directory(root):
    if (root / "probe.json").is_file():
        data = json.loads((root / "probe.json").read_text(encoding="utf-8"))
        rows = data["runs"]
        require(data["status"] == "complete" and len(rows) == 7
                and data["sha256"] == digest(root / "cpu.circ"), "Incomplete or changed CPU probe")
        ticks = CASES["cpu"].expected(data["scale"])["ticks"]
        for index, row in enumerate(rows):
            require(row["index"] == index, "Unexpected trial order")
            verify_trial("cpu", data["scale"], "rust", row)
        if changed_conditions(rows):
            print("Power source or policy changed. Do not combine these runs.")
            return
        print(f"CPU repeatability probe at T{ticks} (one warm-up excluded, six new processes)")
        describe_repeats(rows[1:], ("rust",))
        for i, tick in enumerate(checkpoints(ticks)):
            prefix = distribution([r["prefix_ns"][i] / 1e9 for r in rows[1:]])
            print(f"  T{tick} prefix: {prefix['median_s']:.3f} s  MAD {prefix['mad_pct']:.1f}%")
        return

    data = json.loads((root / "results.json").read_text(encoding="utf-8"))
    summaries = verify(data, root)
    require(summaries == data["summary"] and data["pairs"], "Expected a verified, scored run")
    for name, summary in summaries.items():
        print(name)
        if summary["status"] != "measured":
            print(f"  {summary['status']} (no comparison)")
            continue
        describe_repeats(data["cases"][name]["runs"][2:], ENGINES)
        ratios = summary["paired_ratios"]
        order_gap = 100 * abs(ratios["rust_first"] - ratios["compatibility_first"]) / ratios["median"]
        print(f"  Paired MAD {ratios['mad_pct']:.1f}%  difference by order {order_gap:.1f}%")


def probe(app, root, scale=SIZES["cpu"]):
    install = installation(app)
    case = CASES["cpu"]
    ticks = case.expected(scale)["ticks"]
    data = dict(status="running", scale=scale, machine=machine(*install, None), sources=source_digests(), runs=[])
    root.mkdir(parents=True)
    path = root / "cpu.circ"
    case.build(path, scale)
    data["sha256"] = digest(path)
    print(f"{root}  ·  {data['machine']['cpu']}  ·  {ticks:,} ticks", flush=True)
    for index in range(7):
        row = dict(index=index, engine="rust", started=datetime.now(timezone.utc).isoformat(),
                   **conditions("before"))
        data["runs"].append(row)
        try:
            run_checked(install, "cpu", path, data, row, 2400)
            print(f"  {index or 'warm-up'}  {row['elapsed_ns'] / 1e9:.3f} s", flush=True)
            if index == 6:
                data["status"] = "complete"
        except BaseException:
            data["status"] = "failed"
            raise
        finally:
            save(root, data, "probe.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("directory", nargs="?", type=Path, help="Inspect a benchmark or probe directory")
    source.add_argument("--app", type=Path, help="Run a short CPU repeatability probe")
    parser.add_argument("--out", type=Path, help="New directory for --app")
    parser.add_argument("--scale", type=int, help="Override the CPU repetition count for --app")
    args = parser.parse_args()
    if args.app:
        stamp = datetime.now(timezone.utc).strftime("probe-%Y%m%d-%H%M%S")
        root = (args.out or HERE / "results" / stamp).resolve()
        if root.exists():
            parser.error(f"Output already exists: {root}")
        probe(args.app, root, args.scale if args.scale is not None else SIZES["cpu"])
    else:
        if args.out or args.scale is not None:
            parser.error("Use --out and --scale only with --app")
        root = args.directory
    check_directory(root)
