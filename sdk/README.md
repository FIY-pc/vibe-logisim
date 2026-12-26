# Vibe Logisim 开发库

在已有的 `.circ` 上试输入，或从空白工程搭图、验证后保存。要继续窗口里未保存的工作，请[连接原窗口](workflows.md#先选对工程)。

**先试一个寄存器。** 内置时钟先走一步再把 D 改为 9，Q 仍是 0。交换顺序就读到 9。[Python](python/sequence.md) 和 [Node](typescript/simulation.md) 各有两段可直接运行的示例，使用同一张图。

| 现在要做什么 | [Python](python/README.md) | [TypeScript / Node](typescript/README.md) |
| --- | --- | --- |
| 按表测量，逐行取得读数和判定 | [from_rows](python/sequence.md#沿用自己的表格) | [fromRows](typescript/simulation.md#沿用自己的表格) |
| 等待时钟沿或应答 | [等待与应答](python/events.md) | [继续驱动](typescript/timing.md#按电路响应继续驱动) |
| 取出几位，换序后追查原接线 | [select_bits](python/evidence.md#从选出的位查回接线) | [selectBits](typescript/timing.md#从选出的位查回接线) |
| 留下实际读数，换语言复验原图 | [Capture](python/evidence.md#把同一拍的三次读数交给另一个程序) | [Capture](typescript/timing.md#把同一拍的三次读数交给另一个程序) |
| 改预期，沿用已有读数 | [局部复判](python/timing.md#改一项其余照旧) | [局部复判](typescript/timing.md#改一项其余照旧) |
| 从空白图开始，跑通才保存 | [直连线](python/README.md#先跑一条直连线) | [直连线](typescript/README.md#先跑一条直连线) |
| 从现有信号接出支路，保住其他连接 | [接线](python/construction.md) · [核对](python/changes.md) | [接线与核对](typescript/structure.md) |
| 确认哪块 RAM 写入了数据 | [按实例读回](python/events.md#按实例和地址检查-ram) | [按实例读回](typescript/timing.md#按实例和地址检查-ram) |
| 坐标变了，显示器为什么没动 | [检查刷新](python/peripherals.md#检查显示器的刷新条件) | [检查刷新](typescript/timing.md#检查显示器的刷新条件) |
| 接手选区，向原窗口交回一次修改 | [桌面连接](python/desktop.md) | [桌面连接](typescript/desktop.md) |
| 查上次改了什么，保留后来接的线 | [查看改动](python/desktop.md#查看上次改动) | [查看改动](typescript/desktop.md#查看上次改动) |
| 查对象、参数和返回值 | [Python API](python/api.md) | [Node API](typescript/api.md) · [Host API](typescript/host-api.md) |

[换电路或语言后，哪些结果可以带走](workflows.md)
