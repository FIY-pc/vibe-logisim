# 连续仿真时，先写输入还是先走时钟？

同一个[上升沿寄存器](examples/register.circ)，第 1 次推进时可以读到 0，也可以读到 9。两段程序各自从上电开始。若表中每行都需独立上电，用 [Vectors](continuity.md)。

在便携版根目录运行（Python 3.10+）。Windows PowerShell 用 `.\vibelogisim.cmd`，源码版[构建后](projects.md#从源码安装)用 `python3 sdk/python/vibe.py` 替换 `./vibelogisim`。

```sh
./vibelogisim run --example rows
./vibelogisim run --example clock
```

要改示例，将脚本和 `register.circ` 复制到便携版根目录，用 `./vibelogisim run rows.py` 运行副本。

## 沿用自己的表格

[rows.py](examples/rows.py) 每行给齐输入，可附预期。第 0 行设初值，之后每行先推进内置时钟一个 tick（如有），再一起改变输入，最后取样。一个 tick 未必是完整周期。重复行也占一步。外部时钟引脚和其他输入一起写。

```python
# Tick before writing D. Compare clock.py in ../sequence.md.
from pathlib import Path
from vibelogisim import Project, Sequence

first = {"D": 0, "Enable": 1, "Reset": 0}
next_row = {**first, "D": 9}
plan = Sequence.from_rows([first, (next_row, {"Q": 9})], observe=["Q"])
with Project.open(Path(__file__).with_name("register.circ")) as doc:
    report = plan.check(doc.main)
if not report.completed:
    raise RuntimeError(report.error)
for step in report.by_step():
    status = step.check("Q").status if step.checks else "-"
    print(step.tick, step.read("Q"), status)
```

```text
0 0 -
1 0 failed
```

三列是步号、Q 和判定。第 0 步只观察，`checks` 为空。第 1 步故意预期 9，但上升沿到来时 D 仍是 0。`completed` 表示测量完成。有多个目标时，逐项读 `step.checks` 中的 `status`（`passed`、`failed` 或 `unreached`）。用 `step.bits("Q")` 保留未知位。

把 `plan.to_dict()` 存入 JSON，取出后用 `Sequence(data)` 还原计划，再对打开的电路执行 `check`。只更正预期时，`report.with_expected("Q", {1: 0})` 复用本次读数。

## 先设置，再推进

[clock.py](examples/clock.py) 用 `simulate` 自行决定每次写入、推进和读取的顺序。

```python
# Write D before ticking. Compare rows.py in ../sequence.md.
from pathlib import Path
from vibelogisim import Project

initial = {"D": 0, "Enable": 1, "Reset": 0}
with Project.open(Path(__file__).with_name("register.circ")) as doc:
    with doc.simulate(initial=initial) as sim:
        sim.set(D=9)
        sim.tick(1)
        print(sim.ticks, sim.read("Q"))
        sim.set(Reset=1)
        print(sim.ticks, sim.read("Q"))
        sim.set(Reset=0)
        print(sim.ticks, sim.read("Q"))
```

```text
1 9
1 0
1 0
```

两列是内置时钟推进次数和 Q。上升沿先收下 9，拉高复位后读到 0，释放后仍为 0。若复位只遮住输出，释放后就会重新读到 9。三次读数在同一拍，首尾输入也相同，按采样顺序保留每一次。

## 接着做

- [从选出的位查回接线](evidence.md#从选出的位查回接线)
- [保存多次读数、定位与复验](evidence.md#把同一拍的三次读数交给另一个程序)
- [保留行名，把计划放进自己的 JSON](timing.md#沿用自己的表格) · [改一项，其余照旧](timing.md#改一项其余照旧)
- [一个步骤里有多次赋值](timing.md#一个步骤里有多次赋值) · [等待应答](events.md) · [怎样读结果](timing.md#怎样读结果)
- [直接导入与安装](projects.md) · [完整时序指南](timing.md) · [API](api.md) · [入门](README.md)
