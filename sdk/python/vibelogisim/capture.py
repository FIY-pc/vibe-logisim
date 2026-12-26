"""Selected stable readings with shared input history. No scoring or scheduling policy."""
from __future__ import annotations

import json
from collections.abc import Iterable
from dataclasses import dataclass, field, replace
from os import PathLike
from types import MappingProxyType
from typing import TYPE_CHECKING

from .errors import SDKError
from .evidence import _DEFAULT_BATCH_LIMIT, _text, _uint, _unique_items, Probe, Source
from .simulation import Sample
from .vectors import _load_json, _save_json, _values

if TYPE_CHECKING:
    from ._snapshot import DesktopSnapshot
    from .live import AttachedProject
    from .project import Draft, Project

_RUN_FIELDS = {"document", "revision", "dependencies", "circuit", "engine", "run",
               "epoch", "drives", "initial", "observe", "batches"}


def _number(value, maximum=0xFFFFFFFF):
    if _uint(value) > maximum:
        raise ValueError("记录中的计数超出范围")
    return value


def _ticks(value):
    return _number(value, (1 << 53) - 1)


def _object(data, keys=None):
    if not isinstance(data, dict) or (keys is not None and data.keys() != keys):
        raise ValueError("请检查采样记录的字段")
    return data


def _array(data):
    if not isinstance(data, list):
        raise ValueError("采样记录需要数组")
    return data


def _inputs(data, drives):
    values = _values(_object(data))
    if not values.keys() <= drives.keys():
        raise ValueError("输入不在记录的绑定中")
    return values


def _read_run(data):
    """Rebuild each prefix once, including batches between selected readings."""
    _object(data, _RUN_FIELDS)
    if data["engine"] not in ("rust", "compatibility"):
        raise ValueError("未知的仿真引擎")
    drives = {}
    for name, address in _object(data["drives"]).items():
        if isinstance(address, list) and len(address) >= 2:
            drives[_text(name)] = tuple(map(_text, address))
        else:
            drives[_text(name)] = _text(address)
    probes = {}
    for name, item in _object(data["observe"]).items():
        _object(item, {"path", "component", "port"})
        probes[_text(name)] = Probe(tuple(map(_text, _array(item["path"]))),
                                    _text(item["component"]), _number(item["port"]))
    if not probes:
        raise ValueError("需要至少一个观察目标")
    source = Source(_text(data["document"]), _text(data["revision"]), _text(data["dependencies"]),
                    _text(data["circuit"]), data["engine"], _text(data["run"]),
                    MappingProxyType(drives), MappingProxyType(probes), epoch=_number(data["epoch"]),
                    initial=_inputs(data["initial"], drives))
    prefixes = [source]
    last = 0
    for entry in _array(data["batches"]):
        tick, values = _array(entry)
        if _ticks(tick) < last:
            raise ValueError("输入记录时间逆序")
        prefixes.append(prefixes[-1]._after_set(tick, _inputs(values, drives)))
        last = tick
    return prefixes


def _run_data(s):
    return dict(document=s.document, revision=s.revision, dependencies=s.dependencies,
                circuit=s.circuit, engine=s.engine, run=s.run, epoch=s.epoch,
                drives={k: list(v) if isinstance(v, tuple) else v for k, v in s.drives.items()},
                initial=dict(s.initial),
                observe={k: dict(path=list(p.path), component=p.component, port=p.port)
                         for k, p in s.observe.items()},
                batches=[[t, dict(v)] for t, v in s.batches])


def _pick(sample, names):
    if not isinstance(sample, Sample):
        raise TypeError("需要仿真返回的 Sample")
    source = sample._origin()
    if names is None:
        return sample
    values = {k: sample.bits(k) for k in names}
    probes = {k: source.observe[k] for k in names}
    return Sample(sample.ticks, MappingProxyType(values), replace(source, observe=MappingProxyType(probes)))


def _validate_group(samples, ids):
    """Check one trajectory without expanding the prefix of each sample."""
    tail = samples[ids[-1]]._origin()
    # Native runs share linked nodes. Independently decoded selections of the
    # same run may have equivalent, but not identical, prefixes.
    links = [None] * (tail.batch + 1)
    link = tail._last
    for i in range(tail.batch, 0, -1):
        if link is None:
            raise ValueError("输入记录不完整")
        links[i], link = link, link.previous
    if link is not None:
        raise ValueError("输入记录长度不符")
    previous = None
    verified = set()
    for i in ids:
        item = samples[i]
        s = item._origin()
        if (s.document, s.revision, s.dependencies, s.circuit, s.engine, s.initial, s.drives, s.observe) != (
                tail.document, tail.revision, tail.dependencies, tail.circuit, tail.engine,
                tail.initial, tail.drives, tail.observe):
            raise ValueError("同一轮的仿真来源或绑定不一致")
        if (not item.signals or item.signals.keys() != s.observe.keys()
                or any(not isinstance(v, str) or not v or set(v) - set("01xe") for v in item.signals.values())):
            raise ValueError("观察目标与读数不一致")
        pos = s.batch
        tick = _ticks(item.ticks)
        if ((pos and links[pos].ticks > tick) or (pos < tail.batch and links[pos + 1].ticks < tick)):
            raise ValueError("采样时刻与输入批次不一致")
        if previous and previous.ticks == tick and previous.source.batch == pos and previous.signals != item.signals:
            raise ValueError("同一位置的读数不一致")
        previous = item
        link = s._last
        while link is not links[pos] and (pos, id(link)) not in verified:
            if not pos or link is None or (link.ticks, link.values) != (links[pos].ticks, links[pos].values):
                raise ValueError("同一轮的输入历史不一致")
            verified.add((pos, id(link)))
            pos, link = pos - 1, link.previous


@dataclass(frozen=True, slots=True, init=False, eq=False)
class Capture:
    """Keep actual samples without an expected answer. Selection order and repeated
    samples survive JSON exchange. Each run and reset epoch shares its input history.
    Optionally restrict output to selected aliases with signals=["Q"]. The input
    history is still included. Read [recorded signals](evidence.md) before sharing.
    """

    samples: tuple[Sample, ...]
    _groups: tuple[tuple[int, ...], ...] = field(repr=False)

    def __init__(self, samples: Iterable[Sample], *, signals: Iterable[str] | None = None):
        if isinstance(signals, str):
            raise TypeError("请使用信号名列表")
        names = None if signals is None else tuple(map(_text, signals))
        if names is not None and (not names or len(set(names)) != len(names)):
            raise ValueError("需要非空且不重复的信号名")
        items = tuple(_pick(sample, names) for sample in samples)
        if not items:
            raise ValueError("需要至少一次采样")
        by_run = {}
        for i, item in enumerate(items):
            source = item._origin()
            by_run.setdefault((source.run, source.epoch), []).append(i)
        for ids in by_run.values():
            ids.sort(key=lambda i: (items[i].source.batch, items[i].ticks))
            _validate_group(items, ids)
        object.__setattr__(self, "samples", items)
        object.__setattr__(self, "_groups", tuple(map(tuple, by_run.values())))

    def to_dict(self) -> dict:
        """Return detached data for a field in a caller-owned JSON document."""
        runs = []
        rows = [None] * len(self.samples)
        for group, ids in enumerate(self._groups):
            runs.append(_run_data(self.samples[ids[-1]].source))
            for i in ids:
                item = self.samples[i]
                s = item.source
                row = [group, item.ticks, s.batch, dict(item.signals)]
                if s.responders:
                    row.append(list(s.responders))
                rows[i] = row
        return dict(kind="capture", version=1, runs=runs, samples=rows)

    @classmethod
    def from_dict(cls, data: dict) -> Capture:
        """Read and validate a detached capture without starting the simulator."""
        _object(data, {"kind", "version", "runs", "samples"})
        if data["kind"] != "capture" or _uint(data["version"]) != 1:
            raise ValueError("不支持的采样记录格式")
        runs = [_read_run(run) for run in _array(data["runs"])]
        if len({(r[0].run, r[0].epoch) for r in runs}) != len(runs):
            raise ValueError("记录中有重复的运行轮次")
        last = [-1] * len(runs)
        items = []
        for row in _array(data["samples"]):
            if len(_array(row)) not in (4, 5):
                raise ValueError("请检查采样字段")
            group, ticks, batch, values = row[:4]
            if _number(group) >= len(runs) or _number(batch) >= len(runs[group]):
                raise ValueError("采样指向不存在的输入记录")
            s = runs[group][batch]
            if len(row) == 5:
                names = tuple(map(_text, _array(row[4])))
                if not names or len(set(names)) != len(names) or not set(names) <= s.drives.keys():
                    raise ValueError("响应程序的输入绑定无效")
                s = replace(s, responders=names)
            _object(values, s.observe.keys())
            items.append(Sample(_ticks(ticks), MappingProxyType(dict(values)), s))
            last[group] = max(last[group], batch)
        if any(n != len(run) - 1 for n, run in zip(last, runs)):
            raise ValueError("存在未使用的运行或输入批次")
        return cls(items)

    def to_json(self) -> str:
        """Serialize the selected readings, bindings and ordered inputs as JSON text."""
        return json.dumps(self.to_dict(), ensure_ascii=False, separators=(",", ":"))

    @classmethod
    def from_json(cls, text: str) -> Capture:
        """Load JSON text from either SDK. Reject duplicate keys."""
        return cls.from_dict(json.loads(text, object_pairs_hook=_unique_items))

    def save(self, path: str | PathLike[str], *, overwrite: bool = False) -> None:
        """Write JSON. Existing files are protected unless overwrite=True."""
        _save_json(path, self.to_dict(), compact=True, overwrite=overwrite)

    @classmethod
    def load(cls, path: str | PathLike[str]) -> Capture:
        """Load samples offline. No circuit or simulator is required."""
        return cls.from_dict(_load_json(path))

    def replay(self, doc: Project | Draft | AttachedProject | DesktopSnapshot, *,
               limit: int, max_batches: int = _DEFAULT_BATCH_LIMIT) -> Capture:
        """Verify each selected position in one pass per run and epoch on the same
        version. Budgets cover all groups combined. Return fresh samples in selection
        order. Replay recorded response inputs without executing the external model.
        """
        tails = [self.samples[ids[-1]] for ids in self._groups]
        for end in tails:
            end.source._check(doc)
        if sum(p.ticks for p in tails) > _ticks(limit) or sum(p.source.batch for p in tails) > _number(max_batches):
            raise SDKError("重放需要的 tick 或输入批次数超过上限", code="REPLAY_LIMIT")
        results = [None] * len(self.samples)
        for ids, end in zip(self._groups, tails):
            stops = [(s.source.batch, s.ticks, s.signals) for s in (self.samples[i] for i in ids)]
            run, samples = end.source._replay_points(doc, stops, limit, max_batches)
            with run:
                for i, sample in zip(ids, samples):
                    names = self.samples[i].source.responders
                    if names:
                        sample = replace(sample, source=replace(sample.source, responders=names))
                    results[i] = sample
        return Capture(results)
