# 保存读数与复验

[English](../evidence.md)

用 `Capture` 保存一组读数，用 `Failure` 保存一处有明确预期的偏差。要关掉工程再复验，**先保存电路，再从这个文件采样**，并保留原路径。

## 把同一拍的三次读数交给另一个程序

把 [register.circ](../examples/register.circ) 复制到空目录。运行 `vibelogisim guide --json` 可查看随包示例路径，电路与 `rows.py` 在同一目录。

先运行下面的脚本。写入 9，拉高复位，再释放复位，三次都记录 Q。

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

在同一目录运行第二段脚本。先离线读回，再打开原图，逐个位置复验所有已存位串。Node SDK 也能读这份记录。

```python
from vibelogisim import Capture, Project

data = Capture.load("readings.json")
for point in data.samples:
    print(point.ticks, point.source.batch, point.read("Q"))

with Project.open("register.circ") as doc:
    again = data.replay(doc, limit=1, max_batches=3)
    assert [s.read("Q") for s in again.samples] == [9, 0, 0]
```

```text
1 1 9
1 2 0
1 3 0
```

三列是内置时钟计数、输入批号和 Q。三次都在 T1，最后两次虽然都读到 0，仍分属不同批次。

要找原输出引脚，在第二段脚本后接着写。

```python
with Project.open("register.circ") as doc:
    assert data.samples[0].port(doc, "Q").component.label == "Q"
```

### 选择保存哪些读数

- 可按任意顺序选取、保留重复位置，或用 `Capture([sim.sample])` 只存当前样本。按时钟计数去重会丢失读数。
- 省略 `signals` 时保存全部已测信号。选择别名只缩减观察目标。文件仍含输入绑定、初值及到达所选位置所需的全部输入，**分享前请核对内容**。`save` 默认保护已有文件。
- 自定格式可存入 `data.to_dict()`，用 `Capture.from_dict(value)` 读回。JSON 文本用 `to_json()` 和 `from_json(text)`。行名、预期和分组规则另存。

### 确认哪些读数来自同一轮

`Capture` 按 `source.run` 和 `source.epoch` 分组。同组样本共用有序输入历史，信号绑定要一致。复验时每组各开一次仿真，按选择顺序返回新样本。

实验若要求特定初值、固定次数或同一轮内配对，请核对 `source.initial`、样本数和这两个标识。两次独立实验也可能各自复验成功。

## 从选出的位查回接线

继续用第二段脚本的 `data`。第一份读数 Q 是 `1001`。取出的两个 1 在哪根线上？先保留位号，用普通序列操作切片或拼接，需要查线时再用 `resolve` 取得原图上的 [Bit](../api.md#bit)。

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

- `word.bit("Q", 0)` 取最低位，即 `word.bits("Q")` 的最右一位。
- `word.select_bits("Q")` 从最低位开始。指定位号时保留次序和重复项。`.index` 是原信号中的位号，`.value` 保留 `0`、`1`、`x` 和 `e`。
- 跨程序传递时，保存 `Capture`，另存每个选位对应的样本序号、`.signal` 和 `.index`。读回后用 `data.samples[i].bit(name, index)` 还原。预期位序以设计要求为准。

## 留下一个能重现的反例

在空目录生成[寄存器组](../examples/register_bank.py)。

```sh
vibelogisim run --example register_bank bank.circ
```

R17 在下降沿采样。假设检查要求每一路都在上升沿收下 6。写数据和拉高时钟都发生在 T0，仍要保留先后顺序。这里保存第二批输入后的偏差。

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

在同一目录用另一个 Python 进程打开原图，读入记录，找出当时的寄存器端口并独立复验。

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

`sample.failure(name, expected)` 只接受符合位宽、与读数不符的无符号整数预期。JSON 保留实际位串（含未知位 `x`、错误位 `e`）、目标和输入历史。分享前核对名称与输入值。路径用摘要表示，文件不含桌面授权凭据或可控制实验的句柄。

## 样本里保留什么

样本按 `ticks` 和 `signals` 判断是否相等。要追溯来源，另查 `sample.source`。

| 字段 | 含义 |
| --- | --- |
| `document`、`revision`、`dependencies` | 工程身份、采样时的修订与依赖 |
| `circuit`、`engine` | 入口电路与实际引擎 |
| `run`、`epoch` | 独立实验标识与重启次数，次数从 0 开始 |
| `initial` | 首次传播前写入的初值，与第 0 步事件分开 |
| `batch`、`batches` | 本轮成功写入次数，以及按顺序列出的时钟计数和同时写入的值 |
| `drives`、`observe[name]` | 输入绑定，以及观察目标的实例路径、元件 ID 和端口号 |

样本共享先前的输入历史，取用 `batches` 时才展开。只推进时钟不增加输入批次。

`drives` 用元件 ID 标识根电路输入。子图按钮的路径逐级列出放置 ID，最后是按钮 ID。`Failure` 绑定子图按钮时使用第 3 版 JSON。只绑定根电路时，有初值写第 2 版，无初值写第 1 版。

## 复验的边界

调用 `port` 和 `replay` 时提供原文档，两者都核对身份、修订和依赖。

| 错误码 | 对应情况 |
| --- | --- |
| `REFERENCE` | 文档不同。内容相同但规范化路径不同的副本也算另一份 |
| `STALE_REVISION` | 修订不同 |
| `LIBRARIES` | 依赖变化 |
| `REPLAY_LIMIT` | 拍数或输入批次超限，启动前即报错 |
| `REPLAY_MISMATCH` | 未能复现原采样位置或读数 |

草稿、未命名工程与[桌面快照](desktop.md)各自保留原有身份。`replay` 用原引擎从上电开始，依次重放输入、逐位核对，不改工程，也不推进已有实验。

必填的 `limit` 限定总 tick 数，`max_batches` 默认允许 4096 批输入。多组样本按各组走到最后选点的拍数和批次数相加。两项都不限制实际耗时。

复验成功表示原读数再次出现，即使当时的检查失败了。外部应答按原输入重放。要验证新电路或新响应程序，请重跑实验或[时序计划](sequence.md)。想从原采样点换输入，见[从一次采样继续试](continuity.md)。
