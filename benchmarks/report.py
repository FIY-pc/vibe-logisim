"""Recompute summaries from complete, correctly paired raw measurements."""
import argparse
import json
from pathlib import Path
from statistics import median

from measurement import (CASES, CHUNK, ENGINES, HZ, PERIOD_NS, WINDOW,
                         changed_conditions, checkpoints, digest, schedule)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def verify_trial(name, scale, engine, row):
    target = CASES[name].expected(scale)
    require("error" not in row and row.get("engine") == engine,
            f"{name}: missing trial, failure or wrong engine")
    require(0 < row["elapsed_ns"] <= row["total_ns"] and abs(row["wall_difference_ns"]) <= 500_000_000,
            f"{name}: invalid clock interval")
    require({row["power_before"], row["power_after"]} <= {"unknown", "battery", "ac"},
            "Unknown power measurement")
    if name == "desktop":
        require(row["target_hz"] == HZ and row["paused_at"] >= target["ticks"]
                and row["window"] == list(WINDOW) and row["sample_period_ns"] == PERIOD_NS,
                "Wrong desktop conditions or premature display")
        require(0 < row["key_down_ns"] <= row["first_change_ns"] <= row["release_ns"]
                <= row["previous_ns"] < row["elapsed_ns"]
                and row["elapsed_ns"] - row["previous_ns"] <= row["max_gap_ns"]
                and row["samples"] >= 2, "Missing display transitions")
        # Only the pixels and completion lamp are observable in this measurement.
        target = {k: target[k] for k in ("columns", "done")}
    else:
        require(row["chunk_ticks"] == CHUNK and row["warmup_ticks"] == min(4 * CHUNK, target["ticks"] - 1),
                "Inconsistent SDK batches or preconditioning")
        times = [0, *row["prefix_ns"], row["elapsed_ns"]]
        require(len(row["prefix_ns"]) == len(checkpoints(target["ticks"]))
                and all(a < b for a, b in zip(times, times[1:])), "Invalid SDK split times")
    require(row["final"] == target, f"{name}: end state differs from oracle")


def distribution(times):
    middle = median(times)
    return dict(median_s=middle, min_s=min(times), max_s=max(times),
                mad_pct=100 * median(abs(value - middle) for value in times) / middle)


def compare(rows, duration):
    samples = {engine: [duration(row) / 1e9 for row in rows if row["engine"] == engine] for engine in ENGINES}
    result = {e: distribution(samples[e]) for e in ENGINES}
    ratios = [old / fast for old, fast in zip(samples["compatibility"], samples["rust"], strict=True)]
    middle = median(ratios)
    result["ratio_of_medians"] = result["compatibility"]["median_s"] / result["rust"]["median_s"]
    result["paired_ratios"] = dict(median=middle, min=min(ratios), max=max(ratios),
                                   mad_pct=100 * median(abs(r - middle) for r in ratios) / middle,
                                   rust_first=median(ratios[::2]), compatibility_first=median(ratios[1::2]))
    return result


def summarize(name, case, pairs):
    rows, scale = case["runs"], case["scale"]
    require(type(pairs) is int and (pairs == 0 or (pairs >= 6 and pairs % 2 == 0)),
            "Use at least six balanced pairs")
    require(len(rows) == (pairs + 1) * 2, f"{name}: incomplete or extra trials")
    for (pair, engine), row in zip(schedule(pairs), rows, strict=True):
        require(row.get("pair") == pair, f"{name}: invalid pair order")
        verify_trial(name, scale, engine, row)
    if not pairs:
        return {"status": "smoke"}
    scored = rows[2:]
    change = changed_conditions(rows)
    if change:
        return {"status": change}
    ticks = CASES[name].expected(scale)["ticks"]
    result = compare(scored, lambda r: r["elapsed_ns"])
    result.update(status="measured", power=rows[0]["power_before"],
                  total_s=sum(r["total_ns"] for r in rows) / 1e9,
                  scored_s=sum(r["elapsed_ns"] for r in scored) / 1e9)
    if "policy_before" in rows[0]:
        result["policy"] = rows[0]["policy_before"]
    if name == "desktop":
        result["max_sampling_gap_ms"] = max(row["max_gap_ns"] for row in scored) / 1e6
        result["max_finish_gap_ms"] = max(row["elapsed_ns"] - row["previous_ns"] for row in scored) / 1e6
    else:
        result["prefixes"] = [
            dict(ticks=n, **compare(scored, lambda r: r["prefix_ns"][i]))
            for i, n in enumerate(checkpoints(ticks))
        ]
        for e in ENGINES:
            result[e]["ticks_per_second"] = ticks / result[e]["median_s"]
    return result


def verify_check(name, engine, alternate, result):
    goal = CASES[name].expected(1, alternate)
    require(result["engine"] == ("rust" if engine == "auto" else engine) and result["final"] == goal,
            f"{name}: invalid preflight for {engine}")
    if name == "cache":
        require(result["sampled_requests"] >= 256 and result["samples"] >= 2 * result["sampled_requests"],
                "Missing cache trace")
    else:
        require(result["writes_checked"] == goal["writes"]
                and result["before"] == dict(goal, ticks=goal["ticks"] - 1, done=0)
                and result["held"] == dict(goal, ticks=goal["ticks"] + 64), "Missing CPU trace")


def verify(report, root):
    require(report["status"] == "complete", "Run incomplete. Inspect the raw records.")
    require(report["plan"] and set(report["cases"]) == set(report["plan"]), "Missing workload")
    summaries = {}
    for name, scale in report["plan"].items():
        case = report["cases"][name]
        require(case["scale"] == scale and case["expected"] == CASES[name].expected(scale),
                f"{name}: unexpected scale or expected state")
        require(case["sha256"] == digest(root / (name + ".circ")), f"{name}: circuit changed")
        for engine in ENGINES + ("auto",):
            results = report["checks"][CASES[name].__name__][engine]
            require(len(results) == 2, "Missing input variant")
            for alternate, result in enumerate(results):
                verify_check(name, engine, bool(alternate), result)
        summaries[name] = summarize(name, case, report["pairs"])
    return summaries


def describe(summaries):
    for name, summary in summaries.items():
        if summary["status"] == "smoke":
            print(f"{name}: smoke checks passed (no score)")
            continue
        if summary["status"] in ("mixed-power", "mixed-policy"):
            print(f"{name}: power source or policy changed. Repeat under consistent conditions (no score).")
            continue
        print(f"{name} ({summary['total_s'] / 60:.1f} min including setup and warm-up pair)")
        print(f"  Power: {summary['power']}  Policy: {summary.get('policy', 'unknown')}")
        for engine in ENGINES:
            row = summary[engine]
            print(f"  {engine:14} {row['median_s']:.3f} s "
                  f"[{row['min_s']:.3f}, {row['max_s']:.3f}]  MAD {row['mad_pct']:.1f}%")
        ratios = summary["paired_ratios"]
        print(f"  compatibility / rust (medians) {summary['ratio_of_medians']:.2f}x, "
              f"paired range {ratios['min']:.2f}–{ratios['max']:.2f}x, MAD {ratios['mad_pct']:.1f}%")
        if name == "desktop":
            print(f"  Largest finish sampling interval: {summary['max_finish_gap_ms']:.1f} ms")
        else:
            for prefix in summary["prefixes"]:
                print(f"  T{prefix['ticks']} prefix: paired MAD {prefix['paired_ratios']['mad_pct']:.1f}%")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    root = parser.parse_args().directory
    report = json.loads((root / "results.json").read_text(encoding="utf-8"))
    computed = verify(report, root)
    require(computed == report["summary"], "Summary differs from raw trials")
    describe(computed)
