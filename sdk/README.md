# Vibe Logisim SDK

用 **Python** 或 **TypeScript / Node.js** 以代码方式读写 `.circ` 电路、批量跑仿真、做时序校验，或直接连接到当前打开的 Vibe Logisim 桌面窗口提交可撤销修改。

- **Python SDK**：适合批量测试、生成电路和脚本化验证（需要 Python 3.10+）→ [快速开始](python/README.md)
- **TypeScript / Node.js SDK**：适合前端/工具链集成或自建宿主（需要 Node.js 24，便携包已内置）→ [快速开始](typescript/README.md)

## 常见任务导航

| 你想做什么 | Python | TypeScript / Node |
| --- | --- | --- |
| 新建电路、布线与修改现有连接 | [入门示例](python/README.md#先跑一条直连线) · [接线](python/construction.md) · [核对改动](python/changes.md) | [入门示例](typescript/README.md#先跑一条直连线) · [接线与核对](typescript/structure.md) |
| 按输入表批量仿真与时序断言 | [时序与表格](python/sequence.md) · [局部复判](python/timing.md) | [仿真与表格](typescript/simulation.md) · [时序与复判](typescript/timing.md) |
| 等待时钟沿、应答信号或检查 RAM | [事件与 RAM](python/events.md) | [事件与 RAM](typescript/timing.md#按电路响应继续驱动) |
| 调试自定义面板刷新与外设信号 | [外设与面板](python/peripherals.md) | [面板刷新检查](typescript/timing.md#检查显示器的刷新条件) |
| 连接已打开的桌面窗口（选区 / 撤销） | [桌面连接](python/desktop.md) | [桌面连接](typescript/desktop.md) |
| 跨语言复验读数与证据追踪 | [证据与重放](python/evidence.md) | [跨语言复验](typescript/timing.md#在-python-中复验再交回-node) |
| 查阅完整 API | [Python API](python/api.md) | [Node API](typescript/api.md) · [Host API](typescript/host-api.md) |

更多跨电路与跨语言协作说明见 [工作流说明](workflows.md)。
