# Vibe Logisim Python SDK

[English](README.md) · [GitHub](https://github.com/FIY-pc/vibe-logisim) · [API 参考](api.md)

用 Python 3.10+ 构造、检查、对比和仿真 `.circ` 数字电路，并导出原版 Logisim-ITA 2.16 工程包；常规电路无需桌面端、Java 或 Node.js。也支持连接已打开的 Vibe Logisim 桌面窗口提交可撤销修改。

## 安装

```sh
pip install vibelogisim
```

## 常用 CLI 命令

```sh
vibelogisim run --example repair outputs.circ   # 生成并测试一份示例电路
vibelogisim check outputs.circ                  # 仿真前静态检查（悬空输入、位宽、多驱动等）
vibelogisim inspect outputs.circ                # 查看电路结构与引脚
vibelogisim diff a.circ b.circ                  # 对比两份已有电路的改动
```

> 使用便携桌面版时，也可在解压目录运行 `./vibelogisim`（Linux）或 `.\vibelogisim.cmd`（Windows）；从源码构建见[从源码安装](zh/projects.md#从源码安装)。

## 快速开始

保存为 `first.py`，直接运行 `python first.py`：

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

运行后会输出 `(0, 1)` 并保存 `example.circ`；校验失败时草稿自动丢弃，不会覆盖原文件。

## 适用边界

- **仅安装 `vibelogisim` 即可完成**：常规标准电路建图、显存像素屏与字符显存屏、自定义面板校验、静态检查与 diff、Rust 高速仿真，以及导出原版 Logisim-ITA 2.16 可运行工程包。
- **仍需额外环境**：第三方 Java 元件库、生僻原版元件、原版引擎回退与原版 PNG 出图需自备 JDK 17+ 与匹配的原版 Logisim JAR；实时连接桌面窗口需打开桌面版。

## 延伸阅读

- **搭图与修改**：[工程指南](zh/projects.md#从一个文件开始) · [布线与支路](zh/construction.md) · [核对改动](zh/changes.md) · [元件说明](zh/components.md)
- **仿真与验证**：[按表读数与时序](zh/sequence.md) · [事件与 RAM](zh/events.md) · [时序与局部复判](zh/timing.md) · [证据与重放](zh/evidence.md)
- **外设、导出与桌面**：[显存屏与面板](zh/peripherals.md) · [导出原版工程包](zh/export.md) · [连接桌面工作台](zh/desktop.md)
- **命令行内置查询**：`vibelogisim guide --lang zh` / `vibelogisim guide Simulation.read`
