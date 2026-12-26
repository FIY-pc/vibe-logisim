# 保存读数与复验

## 把同一拍的三次读数交给另一个程序

用 [register.circ](examples/register.circ) 做实验。把图放在工作目录，下面两段脚本可分开运行。要把读数交给 Node，也可以换用 Node 版 timing.md 中同名小节的接收端。

```python
from vibelogisim import Capture, Project

with Project.open("register.circ") as doc:
    with doc.simulate(initial={"D": 0, "Enable": 1, "Reset": 0}) as sim:
        sim.set(D=9)
        written = sim.tick()
        held = sim.set(Reset=1)
        released = sim.set(Reset=0)

Capture([written, held, released], signals=["Q"]).save("readings.json")
```

先离线读回。打开原工程后，可一次复验每个位置的全部已存位串。

```python
from vibelogisim import Capture, Project

data = Capture.load("readings.json")
for point in data.samples:
    print(point.ticks, point.source.batch, point.read("Q"))

with Project.open("register.circ") as doc:
    again = data.replay(doc, limit=1, max_batches=3)
    assert [s.read("Q") for s in again.samples] == [9, 0, 0]
```

需要查看原端口和接线时，接着执行下面的代码。这个示例的端口查询需要兼容运行时，前面的引脚复验可以单用 Rust 完成。

```python
with Project.open("register.circ") as doc:
    assert data.samples[0].port(doc, "Q").component.label == "Q"
```

三列是内置时钟计数、输入批号和 Q。三次都在 T1，批号为 1、2、3。最后两次读数相同，位置仍各自保留。可以选择任意顺序、保留重复位置，或用 `Capture([sim.sample])` 只保存一个位置。不要按时钟计数去重。

- `signals` 缺省时保存全部已测信号。选择别名只缩减观察目标。文件仍包含输入绑定、初值和抵达所选位置所需的全部输入。分享前检查内容。已有文件默认受保护。
- 自定表格可以将 `data.to_dict()` 放在一列或一个字段里，另一端用 `Capture.from_dict(value)` 读入。JSON 文本用 `to_json()` 与 `from_json(text)`。行名、要求和分组规则留在自己的程序中。
- 同一次运行、同一次重启后的样本共用有序输入。每组的信号绑定应一致。复验对每组各开一次独立仿真，预算按各组走到最后选点的拍数和批次数相加，按选择顺序返回新样本。历史中的外部响应按输入重放，不恢复响应程序。
- 如果实验要求特定初值、固定取样次数或同一轮内配对，在自己的程序中检查 `source.initial`、样本数量和每份样本的 `source.run` 与 `source.epoch`。两次独立实验也能各自复现。
- `replay` 核对旧图的实际读数。要验证新版电路，重新执行原来的实验程序或[时序计划](sequence.md)。只交一处有明确预期的错误，见下节的 `Failure`。

## 从选出的位查回接线

接在上面的接收程序后。第一份读数 Q 为 `1001`。取出的两个 1 在哪根线上？先拿带位号的读数，用普通序列操作切片或拼接。需要查线时再用 `resolve` 取得原图上的 [Bit](api.md#bit)。

```python
word = data.samples[0]
parts = word.select_bits("Q", [3, 0, 3])
first, second = parts[1:]
assert first.value == second.value == "1"
assert (first.index, second.index) == (0, 3)
with Project.open("register.circ") as doc:
    bit = second.resolve(doc)
    assert bit.index == 3
    assert any(b.port.component.kind == "Register" for b in bit.contacts)
```

`word.bit("Q", 0)` 取最低位，即 `word.bits("Q")` 的最右一位。`word.select_bits("Q")` 从最低位到最高位排列，给定位号时保留你的次序和重复项。比较原始字符用 `.value`，包括 `x` 和 `e`。每一项的 `.index` 始终是原信号中的位号。

跨程序传递时用 Capture 保存样本，另存每个选位对应的样本序号、`.signal` 和 `.index`。读回后用 `data.samples[i].bit(name, index)` 还原。实际接线可以解释读数，预期的位序由实验要求给出。

## 留下一个能重现的反例

[寄存器示例](examples/register_bank.py) 生成的 `bank.circ` 里，第 17 路在下降沿采样。假设检查程序期待全部寄存器在上升沿采样。即使每次操作的时间都显示 T0，复验时仍须先准备数据，再拉高时钟。

```python
from pathlib import Path
from vibelogisim import Project

with Project.open("bank.circ") as p:
    reg = p.main.one(label="R17").inside.one("Register")
    inputs = {"d": p.main.pin("D17"), "clk": p.main.pin("Clock")}
    with p.simulate(drives=inputs, observe={"q": reg.out}) as sim:
        sim.set(d=6, clk=0)
        hit = sim.set(clk=1)
        sim.set(clk=0)

    assert (hit.ticks, hit.source.batch, hit.bits("q")) == (0, 2, "0000")
    report = hit.failure("q", expected=6)
    Path("failure.json").write_text(report.to_json(), encoding="utf-8")
```

另一个 Python 进程只需打开原文件、读取记录，就能找回当时观察的端口并独立复验。

```python
from pathlib import Path
from vibelogisim import Failure, Project

report = Failure.from_json(Path("failure.json").read_text(encoding="utf-8"))
with Project.open("bank.circ") as p:
    target = report.port(p)
    print(target, report.expected, report.actual)
    again = report.replay(p, limit=0)
    assert again.source.run != report.source.run
    assert again.bits("q") == "0000"
```

## 样本里保留什么

- `sample.ticks` 和 `sample.signals` 决定两份样本是否按值相等。`sample.source` 单独记录文档、修订、依赖、入口电路和实际引擎。`run` 区分独立实验，`epoch` 从 0 开始，每次 `reset()` 后加一。
- `source.initial` 记录首次传播前写入的引脚初值，与第 0 步的输入事件分开。对于 `Failure`，绑定子电路实例按钮时使用第 3 版 JSON，路径从入口逐级列出放置 ID，最后一项为按钮 ID。只绑定根电路时，有初值写第 2 版，没有初值写第 1 版。
- `source.batch` 是本次重启以来成功的 `set` 次数。`source.batches` 按序给出每次操作的 tick 与同时施加的输入。前后样本共享先前的输入记录，取用 `batches` 时才展开。推进时钟无需为每拍保留历史。
- `source.drives` 将输入名对应到入口电路中的元件 ID。`source.observe[name]` 给出从入口到目标的实例路径、元件 ID 和端口编号。用 `sample.port(p, name)` 取得当前文档中对应的端口。
- `sample.failure(name, expected)` 只接受与实际值不符且符合位宽的无符号整数预期。实际位串保留未知位 `x` 和错误位 `e`。JSON 包含这一处观察、输入绑定和截至该样本的本轮输入历史。写入前请留意名称与输入值是否适合分享。文件路径用摘要表示，不写入桌面授权凭据或可操控实验的句柄。

## 复验的边界

调用者提供目标文档。`port` 和 `replay` 核对文档身份、修订和依赖。文件身份按规范化路径区分，同内容副本或另存后的新路径返回 `REFERENCE`，修订不同返回 `STALE_REVISION`，外部库版本变化返回 `LIBRARIES`。草稿、未命名工程与[桌面快照](desktop.md)各自保留原有的身份范围。需要关掉工程后再复验时，先保存文件，再从这个文件采样。

`replay` 在独立实验里用记录的引擎从上电初态运行，依次重放输入，到达原采样时刻后逐位核对读数。复验成功表示记录中的读数再次出现。读数不同会抛出 `REPLAY_MISMATCH`。必填的 `limit` 限定总 tick 数，`max_batches` 默认允许 4096 批输入，超过任一预算时在启动前抛出 `REPLAY_LIMIT`。这两项不限制实际耗时。复验不会改写工程或推进已有实验。若要在原采样点改用另一组输入，见[从一次采样继续试](continuity.md)。
