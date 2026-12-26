"""Run one independent requirement across multiple local submissions, one JSON result per line."""
import argparse
import json
from pathlib import Path

from vibelogisim import CircuitTest, Project, SDKError


def assess(test, path):
    # No permission to load external libraries is granted by this example.
    with Project.open(path) as doc:
        report = test.check(doc)
        result = {"passed": report.passed, "total": report.total, "engine": report.engine}
        if report.unavailable:
            result["status"] = "incomplete"
        elif report.failed:
            result["status"] = "failed"
        else:
            result["status"] = "passed"
        if report.failed:
            result["first"] = report.failed[0].to_dict()
            result["example"] = CircuitTest.from_failure(report).to_dict()
        return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("test", type=Path)
    parser.add_argument("design", nargs="+", type=Path)
    args = parser.parse_args()
    test = CircuitTest.load(args.test)
    complete = True
    for index, path in enumerate(args.design, start=1):
        try:
            result = assess(test, path)
        except (SDKError, ValueError, OSError) as error:
            result = {"status": "error", "code": getattr(error, "code", "INPUT")}
        # The stable index distinguishes identical basenames without exposing absolute paths.
        row = {"index": index, "file": path.name, "circuit": test.circuit, **result}
        print(json.dumps(row, ensure_ascii=False), flush=True)
        complete &= row["status"] == "passed"
    return 0 if complete else 1


if __name__ == "__main__":
    raise SystemExit(main())
