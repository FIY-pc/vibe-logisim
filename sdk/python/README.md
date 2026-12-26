# 用 Python 构造、修改和验证电路

已有 `.circ`，从[按表读数与判定](sequence.md#沿用自己的表格)或[先写输入再推进时钟](sequence.md#先设置再推进)开始。便携版根目录运行 `./vibelogisim run --example rows`，第 1 步会读到 0，和示例预期 9 不符。换 `clock` 先写再走，同一个寄存器就收到了 9。

## 先跑一条直连线

使用 Python 3.10+。在便携版根目录把代码存为 `first.py`，确保没有同名 `example.circ`，运行 `./vibelogisim run first.py`。Windows PowerShell 用 `.\vibelogisim.cmd` 替换 `./vibelogisim`。从源码[准备环境](projects.md#从源码安装)后可用 `python first.py`。

```python
from vibelogisim import Project, Sequence

with Project.new() as project, project.edit() as draft:
    main = draft.main
    a = main.input("A", (60, 100))
    y = main.output("Y", (280, 100))
    main.connect(a, y)
    plan = Sequence.from_steps(inputs={"A": 0}, steps=[{"A": 1}], expected={"Y": {0: 0, 1: 1}})
    report = plan.check(main)
    print(report.trace("Y"))  # (0, 1)
    if report.status == "passed":
        project.apply(draft)
        project.save("example.circ")
```

应输出 `(0, 1)` 并保存 `example.circ`。把预期中的最后一个 1 改成 0，换个新输出文件名再跑。读数相同，但检查失败，草稿丢弃，不会写盘。

## 接着做

- [从已有文件开始](projects.md#从一个文件开始) · [加一条支路](construction.md) · [修改、验证、保存](projects.md#修改验证保存)
- [保留输入表和行名交给 Node](timing.md#沿用自己的表格) · [只改预期](timing.md#改一项其余照旧) · [重放失败](evidence.md)
- [检查显示器刷新](peripherals.md) · [核对 RAM 写入](events.md#按实例和地址检查-ram) · [等待应答](events.md)
- [连接未保存的工作台](desktop.md) · [Python API](api.md) · [完整指南与直接导入](projects.md)

用 `./vibelogisim guide Simulation.read` 查方法，`./vibelogisim guide sequence` 看时序示例。
