# 寄存器在什么时候读到新输入？

[English](../sequence.md)

在已安装 `vibelogisim` 的 Python 3.10+ 环境里运行这两个示例。它们都让同一个[上升沿寄存器](../examples/register.circ)从上电开始。第一次推进时，前者读到 0，后者读到 9。

```sh
vibelogisim run --example rows
vibelogisim run --example clock
```

想自己改，运行 `vibelogisim guide --json` 查看示例路径。把 [rows.py](../examples/rows.py)、[clock.py](../examples/clock.py) 和 `register.circ` 复制到同一目录。修改副本后，在该目录运行 `vibelogisim run rows.py`。

## 沿用自己的表格

`Sequence.from_rows` 要求每行给齐相同的输入列。第 0 行设初值，之后每行先推进一次内置时钟（如有），再同时写入有变化的输入，最后取样。

一次推进未必是完整周期。重复行也占一步。外部时钟引脚与其他输入一起写。若每行都要重新上电，用 [Vectors](continuity.md#改完后哪几组输入退步了)。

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

三列依次是步号、Q 和判定。第 0 步只观察，`step.checks` 为空。第 1 步故意预期 9，实际在上升沿到来时 D 仍是 0，所以检查失败。

- `report.completed` 表示各步都测完了。逐项查看 `step.checks` 中的 `status`，可能是 `passed`、`failed` 或 `unreached`。
- 用 `step.bits("Q")` 保留未知位和错误位。
- 只更正预期时，`report.with_expected("Q", {1: 0})` 复用本次读数。要重测，可把 `plan.to_dict()` 存成 JSON，读回后用 `Sequence(data)` 还原计划，再对电路执行 `check`。

## 先设置，再推进

用 `simulate` 自己决定写入、推进和读取的顺序。先写 D，推进一次，随后在同一拍拉高并释放复位。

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

两列是内置时钟推进次数和 Q。上升沿收下 9，复位后读到 0，释放后仍为 0。若复位只遮住输出，释放后就会重新读到 9。

三次读数在同一拍，首尾输入也相同，仍要按采样顺序保留每一次。

## 接着做

- [保存同一拍的三次读数](evidence.md#把同一拍的三次读数交给另一个程序) · [从选出的位查回接线](evidence.md#从选出的位查回接线)
- [保留行名，把计划放进自己的 JSON](timing.md#沿用自己的表格) · [改一项，其余照旧](timing.md#改一项其余照旧)
- [一个步骤里有多次赋值](timing.md#一个步骤里有多次赋值) · [等待应答](events.md) · [怎样读结果](timing.md#怎样读结果)

[入门](projects.md) · [从源码安装](projects.md#从源码安装) · [完整时序指南](timing.md) · [API](../api.md)
