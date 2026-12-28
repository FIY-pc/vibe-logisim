"""One SDK trial. Invoked by run.py through the selected application's launcher."""
import json
from pathlib import Path
import sys
import time

from measurement import CASES, CHUNK, checkpoints, elapsed, stamp


def advance(sim, count):
    end = sim.ticks + count
    while sim.ticks < end:
        step = min(CHUNK, end - sim.ticks)
        target = sim.ticks + step
        if sim.tick(step).ticks != target or sim.ticks != target:
            raise AssertionError(f"Requested T{target}, reached T{sim.ticks}")


def measure(case, path, scale, engine):
    goal = case.expected(scale)
    ticks = goal["ticks"]
    start = time.perf_counter_ns()
    with case.session(path, engine) as sim:
        if sim.engine != engine:
            raise AssertionError(f"Requested {engine}, got {sim.engine}")
        opened = time.perf_counter_ns()
        # Exercise the same loaded circuit before each trial, including Java
        # compilation of hot paths. A reset restores the cold circuit state.
        warm = min(4 * CHUNK, ticks - 1)
        case.start(sim)
        advance(sim, warm)
        case.start(sim)
        initial = case.read(sim)
        zero = {k: [0] * len(v) if isinstance(v, list) else 0 for k, v in goal.items()}
        if initial != zero:
            raise AssertionError(f"Unexpected initial state: {initial}")
        boundaries = checkpoints(ticks)
        splits = []
        begin = stamp()
        for boundary in boundaries:
            advance(sim, boundary - sim.ticks)
            splits.append(time.perf_counter_ns() - begin[0])
        advance(sim, ticks - 1 - sim.ticks)
        penultimate = sim.read("done")
        sim.tick()
        end = stamp()
        final = case.read(sim)
        if penultimate != 0 or final != goal or sim.engine != engine:
            raise AssertionError(f"Expected first completion at {goal}, got {penultimate} then {final}")
        sim.tick(17)
        if case.read(sim) != dict(goal, ticks=ticks + 17):
            raise AssertionError("Completion state did not hold")
        return dict(engine=sim.engine, final=final, prefix_ns=splits, **elapsed(begin, end),
                    open_ns=opened - start, warmup_ns=begin[0] - opened,
                    warmup_ticks=warm, chunk_ticks=CHUNK)


def main():
    op, name, path, scale, engine = sys.argv[1:]
    case = CASES[name]
    if op == "check":
        checks = [case.check(Path(path), engine, 1, alternate) for alternate in (False, True)]
        result = dict(checks=checks)
    else:
        result = measure(case, Path(path), int(scale), engine)
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    main()
