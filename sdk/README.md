# Vibe Logisim SDK

用 **Python 3.10+** 以代码方式读写 `.circ` 电路、做仿真前静态检查、批量跑高速仿真、导出原版 Logisim-ITA 2.16 工程包，或直接连接到当前打开的 Vibe Logisim 桌面窗口提交可撤销修改。

```sh
pip install vibelogisim
```

完整入门与 CLI 说明见 **[Python SDK 快速开始（中文）](python/README.zh.md)** / **[English README](python/README.md)**。

## 常见任务导航

| 你想做什么 | 中文指南 | English |
| --- | --- | --- |
| 安装、CLI 与第一条直连线 | [中文入门](python/README.zh.md#快速开始) · [工程指南](python/zh/projects.md) | [Quick Start](python/README.md#quick-start) · [Projects](python/projects.md) |
| 搭图、布线与核对改动 | [接线](python/zh/construction.md) · [核对改动](python/zh/changes.md) · [元件说明](python/zh/components.md) | [Wiring](python/construction.md) · [Diffs](python/changes.md) · [Components](python/components.md) |
| 批量仿真、时序断言与局部复判 | [时序与表格](python/zh/sequence.md) · [局部复判](python/zh/timing.md) · [证据与重放](python/zh/evidence.md) | [Sequences](python/sequence.md) · [Timing](python/timing.md) · [Evidence](python/evidence.md) |
| 等待时钟沿、应答信号或检查 RAM / 显存 | [事件与 RAM](python/zh/events.md) · [显存屏与面板](python/zh/peripherals.md) | [Events & RAM](python/events.md) · [Peripherals](python/peripherals.md) |
| 导出原版 Logisim-ITA 2.16 工程包 | [导出说明](python/zh/export.md) | [Export](python/export.md) |
| 连接已打开的桌面窗口（选区 / 撤销） | [桌面连接](python/zh/desktop.md) | [Desktop Session](python/desktop.md) |
| 查阅完整 API | [Python API](python/api.md) | [Python API](python/api.md) |

> 注：仓库内的 `sdk/typescript` 保留给桌面端内部宿主与前端工程使用，不再作为独立公开包分发。
