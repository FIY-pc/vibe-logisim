# 选择工程、复用读数与跨语言交换文件

[回到开发库](README.md) · [Python](python/README.md) · [Node](typescript/README.md)

## 接着上次的检查做

时序计划调用一次 `plan.check(circuit)`（Node 用 `await`）即可。拿到完整的 `report` 后，关掉工程也能用原读数继续。步号从 0 开始。

| 现在想做什么 | Python | Node |
| --- | --- | --- |
| 一行给一组完整输入和预期 | `Sequence.from_rows(rows)` | `Sequence.fromRows(rows)` |
| 按原顺序取每一步的读数与判定 | `report.by_step()` | `report.byStep()` |
| 把计划放进自己的 JSON 文件，取出后重测 | `plan.to_dict()` · `Sequence(data)` | `plan.toJSON()` · `new Sequence(data)` |
| 更正一步，其余照旧 | `report.with_expected("Q", {1: 0})` | `report.withExpected("Q", {1: 0})` |
| 拿另一份要求核对原读数 | `report.record.check(other)` | `report.record.check(other)` |
| 换电路，重测原来的全部要求 | `report.sequence.check(c)` | `await report.sequence.check(c)` |
| 让别人重测，带上各步输入和要求 | `report.sequence.save("plan.json")` | `await report.sequence.save("plan.json")` |

要在原文件上[复现一次偏差](python/evidence.md)，取 `report.failed[0].failure()` 即可。完整计划会包含首错之后的输入，分享前请确认范围。

## 先选对工程

拿到磁盘文件用 `Project.open`。只想列出内容和外部依赖用 `Project.inspect`。要继续别人屏幕上那次尚未保存的编辑，用 `Client.attach` 连接目标窗口。文件名相同的窗口也可能有不同的内容。手上有选区引用时，用引用找回原窗口和修订。

在 `edit()` 返回的草稿里试改和验证。单独打开的文件只有在 `apply` 后才采用草稿，`save` 才写盘。接入现有窗口时，`apply` 交回一次可撤销的改动，保存受工作台设置控制。拿到新修订后重新取元件。遇到冲突，先查清原来要改的接线还在不在。

## 同一张图，为什么会读出两个值

一个单元定义里只有一块 RAM。主图把它放了两次，分别命名为 A、B。编辑定义会影响两处，运行时 A 和 B 却分别存储数据。要查 A 写了什么，从主图启动实验，沿 A 的 `inside` 找到 RAM。直接运行单元定义会启动另一场实验。

检查一次写入，可以依次问三个问题。

1. 时钟线接到了哪个端口？在 Python 里取 `ram["clock"]`，在 Node 里取 `await ram.port("clock")`，再查接线。角色取决于实际元件配置。
2. 写入沿到来时，线上是什么？在 `simulate` 时声明要观察的信号。按批次改变输入，保留边沿前后的样本。只看最后一刻可能错过同一步里发生的变化。
3. 存储字变了吗？推进到写入后的稳定点，用 `sim.memory` 读该实例的字地址。用另一个实例或相邻地址检查有没有误写。设备查询读的是当前实验，想保留结果就在继续推进前取出。

同样的区别也出现在显示器上。保持刷新信号不变，只移动鼠标。用 `sim.read` 读到新坐标时，`sim.received` 仍可能给出上一次的坐标。接收值可以证明设备收下了什么。像素位置、遮挡和颜色还要观察实际画面。

## 哪些结果可以带走

| 手里的东西 | 能继续做什么 | 何时需要重新取得 |
| --- | --- | --- |
| 保存的工程与依赖 | 换一门语言打开，继续编辑或重做实验 | 输入和正在运行的 RAM 内容不会随普通保存保留 |
| 时序记录 | 对已采集的目标换预期，定位第一次差异 | 变更输入顺序、补测目标或检查改过的设计时重新运行 |
| [失败记录](python/evidence.md#复验的边界) | 从原工程重放到首次错误。先存盘，再从已保存的版本采样 | 文件路径、版本或依赖变化时，用[可重复执行的用例](typescript/timing.md#在-python-中复验再交回-node)重新测量 |
| 当前工作台的读数 | 用 `doc.sample` 同时查看多个元件 | 现场时钟可继续推进，分多次读到的值未必同时存在 |
| 接入的文档与元件对象 | 在有效连接、修订和实例内操作 | 换程序后按文件、定义、实例和端口重新定位 |
