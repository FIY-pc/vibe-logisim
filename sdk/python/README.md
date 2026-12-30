# Vibe Logisim Python SDK

用 Python 3.10+ 构造、修改和验证 `.circ` 电路，或连接当前打开的桌面工作台提交可撤销修改。

## 先跑一条直连线

在 Windows 或 Linux 便携版根目录保存下面的 `first.py`，然后运行：

```sh
./vibelogisim run first.py        # Linux
.\vibelogisim.cmd run first.py    # Windows PowerShell
```

> 如果从源码构建，先按[从源码安装](projects.md#从源码安装)配置环境，之后可直接运行 `python first.py`。

```python
from vibelogisim import Project, Sequence

with Project.new() as project, project.edit() as draft:
    main = draft.main
    a = main.input("A", (60, 100))
    y = main.output("Y", (280, 100))
    main.connect(a, y)

    plan = Sequence.from_steps(
        inputs={"A": 0},
        steps=[{"A": 1}],
        expected={"Y": {0: 0, 1: 1}},
    )
    report = plan.check(main)
    print(report.trace("Y"))  # (0, 1)

    if report.status == "passed":
        project.apply(draft)
        project.save("example.circ")
```

运行后会输出 `(0, 1)` 并保存 `example.circ`；如果把预期输出改错，校验失败时草稿会自动丢弃、不会覆盖磁盘文件。

也可以直接运行随包示例体验时序测试：

```sh
./vibelogisim run --example rows
```

## 延伸阅读

- **搭图与修改**：[从已有文件开始](projects.md#从一个文件开始) · [布线与支路](construction.md) · [核对改动](changes.md)
- **仿真与验证**：[按表读数与时序](sequence.md) · [等待应答与 RAM 读写](events.md) · [证据与局部复判](timing.md) · [重放失败](evidence.md)
- **外设与桌面**：[检查自定义面板刷新](peripherals.md) · [连接已打开的工作台](desktop.md)
- **参考文档**：[Python API](api.md) · [完整指南与直接导入](projects.md)

命令行内置文档查询：`./vibelogisim guide Simulation.read` / `./vibelogisim guide sequence`。
