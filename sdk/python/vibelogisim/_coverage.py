"""Geometric coverage and the private part of a connection on the original sheet."""
from collections import Counter, defaultdict

from ._terminals import _adjacency
from .errors import SDKError


def coverage(segments):
    """Canonical disjoint intervals. Cost depends on bends, not coordinate range."""
    runs = defaultdict(list)
    for start, end in segments:
        (x, y), (u, v) = sorted((start, end))
        if x == u and y != v:
            runs["x", x].append((y, v))
        elif y == v and x != u:
            runs["y", y].append((x, u))
        else:
            raise SDKError("Cannot verify a zero-length or diagonal wire.", code="UNRESOLVED")
    for axis, spans in runs.items():
        merged = []
        for a, b in sorted(spans):
            if merged and a <= merged[-1][1]:
                merged[-1] = (merged[-1][0], max(b, merged[-1][1]))
            else:
                merged.append((a, b))
        runs[axis] = merged
    return dict(runs)


def _subtract(spans, keep):
    i = 0
    for a, b in spans:
        while i < len(keep) and keep[i][1] <= a:
            i += 1
        while i < len(keep) and keep[i][0] < b:
            left, right = keep[i]
            if a < left:
                yield a, left
            a = max(a, right)
            if a >= b:
                break
            i += 1
        if a < b:
            yield a, b


def difference(old, new):
    for (axis, fixed), spans in sorted(old.items()):
        for a, b in _subtract(spans, new.get((axis, fixed), ())):
            if axis == "x":
                yield (fixed, a), (fixed, b)
            else:
                yield (a, fixed), (b, fixed)


class Branches:
    """Follow physical wire pieces, never tunnel names or document wire IDs."""
    def __init__(self, focus, ports):
        self._adjacent = _adjacency(focus)
        self._ports = Counter(at for _, _, _, ends in ports.values()
                              for at, _, _ in ends.values())

    def path(self, at):
        if self._ports[at] != 1 or len(self._adjacent.get(at, ())) > 1:
            raise SDKError(f"Another port or a branch meets the port at {at}.", code="AMBIGUOUS")
        path = []
        seen = set()
        previous = None
        while True:
            if at in seen:
                raise SDKError("The branch forms a loop.", code="UNRESOLVED")
            seen.add(at)
            if previous is not None and (self._ports[at] or len(self._adjacent[at]) != 2):
                break
            next_points = [p for p, _ in self._adjacent.get(at, ()) if p != previous]
            if not next_points and previous is None:
                break
            if len(next_points) != 1:
                raise SDKError(f"Could not identify the branch at {at}.", code="UNRESOLVED")
            previous, at = at, next_points[0]
            path.append((previous, at))
        return tuple(path)
