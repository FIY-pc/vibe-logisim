# 等待握手，检查设备收到了什么

[English](../events.md)

运行[握手示例](../examples/handshake.py)。Python 依次发送 A、A、B。寄存器和与门搭出的接收器在前两个上升沿还没准备好，随后连续接收三笔。

```sh
vibelogisim run --example handshake
```

```text
T5  A
T7  A
T9  B
```

两次 A 之间数据线没有变化，仍要按握手计为两笔，并核对沿后的寄存器。发送端只在 Python 里运行，工程不会依赖它。

以下各节使用工程、草稿或[桌面快照](desktop.md)的独立 `simulate()` 实验。也可直接[按实例和地址检查 RAM](#按实例和地址检查-ram) 或[检查显示器的刷新条件](peripherals.md#检查显示器的刷新条件)。

## 停在下一笔

用 `vibelogisim guide --json` 查找 `handshake.py`，复制到自己脚本旁，再用 Python 运行自己的脚本。回调需要读取的输入引脚也要放进 `observe`。

```python
from handshake import receiver, sender
from vibelogisim import Project

def received(e):
    return e.accepted("clk", "Valid", "Ready")

with Project.new() as project, project.edit() as draft:
    c = draft.main
    receiver(c)
    probes = {pin.label: pin for pin in c.find("Pin")}
    probes["clk"] = c.one("Clock").out
    with c.simulate(observe=probes) as s:
        s.respond(sender(b"AAB"), drives=("Valid", "Data"))
        trace = []
        s.watch(trace.append)
        s.set(Reset=1, Ready=0)
        s.set(Reset=0)
        s.tick(4)
        s.set(Ready=1)
        hit = s.next_event(limit=20, received=received)
        word = hit.before.read("Data")
        assert hit.after.ticks == 5
        assert hit.after.read("Last") == word == ord("A")
```

`accepted` 要求一位时钟信号出现上升沿，且沿前各使能信号都明确为 1。未知位不算 1。这里还要核对沿前的 `Data` 是否等于沿后的 `Last`。

| 等待目标 | 调用 |
| --- | --- |
| Ready 为高，含当前时刻 | `s.until("Ready", 1, limit=20)` |
| 读到的位串变化 | `s.until_change("Data", limit=20)` |
| 下一次时钟下降沿 | `s.next_edge("clk", edge="falling", limit=20)` |
| 下一笔接收 | `s.next_event(limit=20, received=received)` |

`next_event` 从下一次动作开始寻找。可同时传多个具名条件，第一次命中即停。`hit.matches` 列出这次命中的全部名称。可用 `e.rising("clk")`、`e.falling("clk")` 和普通 Python 条件定义事件。

`watch` 从登记起直到实验结束，每次动作完成后调用各观察函数。它们收到同一事件。可以反复读取停点，下一次等待从停点之后继续。示例用 `trace` 自行保存事件，也可在回调里用 `if received(e)` 筛选。

默认每个动作让全部内置时钟一起推进一个 tick。有观察或响应程序时，等待和 `tick(n)` 逐 tick 处理，长区间可能变慢。最后一步命中也算。超时报 `WaitTimeout`，实验停在最后完成的位置，请求和应答仍保留。

### 用输入脚驱动时钟

假设另一个电路把 `clk` 绑定为可驱动、可观察的输入，初始为低。自行提供动作，两次等待传入同一迭代器，就能从上次停点继续。

```python
plan = iter([{"clk": 1}, {"clk": 0}, {"clk": 1}])
first = s.next_event(steps=plan, limit=3, rise=lambda e: e.rising("clk"))
second = s.next_event(steps=plan, limit=2, rise=lambda e: e.rising("clk"))
```

一个字典代表同时写入一批输入，不消耗 tick。`None` 表示推进一个内置 tick。`limit` 计算这些动作的次数。还需下一步但迭代器已结束时，报 `NO_STIMULUS`。等待不会替外部时钟引脚产生脉冲。

## 让一个程序暂时代答

假设被测电路保持 Req 直到收到 Ack。在已打开的实验 `s` 中观察 `Reset`、`clk`、`Req` 和 `Ack`，将 `Ack`、`Data` 绑定为被测电路的输入。这里 `Data` 至少要有 6 位才能表示 42。注册下面的函数在上升沿应答。

```python
def memory(e):
    if e.restarted or e.after.read("Reset"):
        return {"Ack": 0}
    if not e.rising("clk"):
        return {}
    if e.before.read("Req") and not e.before.read("Ack"):
        return {"Ack": 1, "Data": 42}
    return {"Ack": 0}

s.respond(memory, drives=("Ack", "Data"))
```

注册只预留输入，不立即驱动电路。第一次动作可以先施加复位。此后每次 `set`、每个 tick 和 `reset()` 各调用一次。返回 `{}` 表示保持。争用输入或越权写入时报 `DRIVE_CONFLICT`。

### 选择读数时刻

| 字段 | 时刻 |
| --- | --- |
| `e.before` | 动作前的稳定点 |
| `e.after` | 动作已传播至稳定，尚未收到外部程序的应答 |
| `e.settled` | 应答合并成一批，电路再次稳定。响应函数中为 `None` |
| `e.inputs` | 发起动作的 `set` 输入。推进或重启时为 `None` |

响应函数比较 `before` 和 `after`。观察函数与停点条件还能比较 `after` 和 `settled`。一次动作内信号可能先升后降。若动作本身使时钟上升，`accepted` 在 `before` 检查使能。若应答使时钟上升，则检查 `after`。重启不算边沿。

还需另查接收端。数据和时钟同时改变、有内部派生时钟或传播中出现短脉冲时，单凭相邻稳态无法确认实际锁存值。

所有响应程序看到同一事件，彼此状态应独立。合并应答后只再传播一次，不递归触发回调。回调不能推进或关闭当前实验。若响应或写回失败，原异常会传出，后续读取和推进报 `RESPONSE_FAILED`。请重新建立实验和响应程序。

## 换成一张存储器电路

假设同步存储器使用外部时钟和异步复位。为它单独启动 `ram` 仿真，整个实验中保持打开。定义下面的函数后，将上例的注册改为 `s.respond(connect(ram), drives=("Ack", "Data"))`。

```python
def connect(ram):
    def answer(e):
        if e.restarted:
            ram.reset()
        request = e.before if e.rising("clk") else e.after
        reply = ram.set(clk=e.after.read("clk"), Reset=e.after.read("Reset"),
                        Req=request.read("Req"), Addr=request.read("Addr"))
        return {"Ack": reply.read("Ack"), "Data": reply.read("Data")}
    return answer
```

除了先前的请求信号，还要观察 `Addr`。存储器在上升沿使用沿前的 Req 和 Addr，两沿之间也接收更新，避免漏掉异步复位。双方要能在一次交换后稳定。耦合更紧的组合反馈应接进同一张电路。

- `s.set(Reset=1)` 的结果由接线和模型决定。若设备已经取出待发应答，清掉 CPU 的等待位时是否也清掉应答有效位，需要分别验证。
- `s.reset()` 重启整个实验。参与程序应根据 `e.restarted` 重新初始化自己的状态。
- [失败记录](evidence.md)按实际输入重放，含模型给出的应答。更换存储器或时延时，保留外部刺激和断言，重新挂接程序，让双方重新决定何时请求和应答。

## 上电时的输入

`circuit.simulate(initial={"Clock": 1, "D": 6})` 在首次传播前同时写入根电路引脚初值。Clock 起初就是高电平，不产生上升沿。若已稳定为低，再调用 `sim.set(Clock=1)` 就会产生上升沿。使用 `drives` 时，`initial` 的键要用已绑定的别名。

`sim.reset()` 恢复启动初值。`sim.reset(initial={"D": 9})` 只为本次重启替换初值，未列出的引脚取默认值。`sim.reset(initial={})` 全部取默认值。`sim.clocked` 表示能否推进内置时钟。没有内置时钟仍可用[外部输入序列](sequence.md)。

## 按实例和地址检查 RAM

在空目录运行 [RAM 示例](../examples/ram.py)。程序保存接线，重开文件后再检查两个实例。省略文件名时使用临时文件。写入的数据只在本次仿真中有效。

```sh
vibelogisim run --example ram ram.circ
```

两个 `Cell` 实例共用时钟，地址端都接 3，数据端都接 `0xA5`，各有独立的写入按钮。只看数据输入分不出哪一块 RAM 写入成功。用 `sim.memory` 读取地址 2、3、4。

```python
from vibelogisim import Project

with Project.open("ram.circ") as project:
    a = project.main.one("Cell", label="A").inside
    b = project.main.one("Cell", label="B").inside
    drives = {"A": a.one("Button"), "B": b.one("Button")}
    with project.simulate(drives=drives) as sim:
        sim.set(A=1, B=0)
        sim.tick()
        assert sim.memory(a.one("RAM"), offset=2, count=3) == (0, 165, 0)
        assert sim.memory(b.one("RAM"), offset=2, count=3) == (0, 0, 0)
```

从 `project.main` 找到各放置处，再经 `.inside` 进入。`project.circuit("Cell")` 只选中共享定义，无法区分运行中的 A 和 B。

| 时刻 | 动作 | A 的地址 2–4 | B 的地址 2–4 |
| --- | --- | --- | --- |
| T0 | 首个上升沿前按下 A | `(0, 0, 0)` | `(0, 0, 0)` |
| T1 | 第一个上升沿 | `(0, 165, 0)` | `(0, 0, 0)` |
| T3 | 松开 A、按下 B，推进到下个上升沿 | `(0, 165, 0)` | `(0, 165, 0)` |

## 检查设备此刻收下的内容

`sim.received` 和 `sim.memory` 是 SDK 提供的方法。前面的 `received(e)` 和 `memory(e)` 是示例自定义的回调。

继续用 `ram.circ`，在草稿里给共享的 `Cell` 定义加一个实时刷新的面板。只按下 A，它的面板应收到 1，B 的面板应收到 0。退出草稿时原文件保持不变。

```python
from vibelogisim import Project

with Project.open("ram.circ") as project, project.edit() as draft:
    cell = draft.circuit("Cell")
    panel = cell.peripherals.display(
        (600, 200), inputs={"Mark": 1}, update="live",
        layers=[dict(id="text", kind="text", x=12, y=20, anchor="left",
                     content="{Mark}", size=16, color="#253340")],
    )
    cell.connect(cell.one("Button").out, panel.signals["Mark"])

    left, right = [draft.main.one("Cell", label=n).inside for n in ("A", "B")]
    buttons = {"L": left.one("Button"), "R": right.one("Button")}
    with draft.simulate(drives=buttons) as sim:
        sim.set(L=1, R=0)
        sim.tick()
        assert sim.memory(left.one("RAM"), offset=3, count=2) == (165, 0)
        screen = left.peripherals.displays.one()
        assert sim.received(screen) == {"Mark": "1"}
        assert sim.received(right.peripherals.displays.one()) == {"Mark": "0"}
```

按钮和根电路输入脚可在同一批 `set` 中生效。子图内的引脚仍由父图驱动。按钮不能写入 `initial`。

| 查询 | 返回结果 |
| --- | --- |
| `sim.memory(component, offset=0, count=1)` | 按字寻址，返回含 1–128 个无符号整数的元组。支持 RAM 和 ROM，越界整次失败 |
| `sim.received(screen)` | 面板上次接收的各输入位串。整体为 `None` 表示没有有效帧，单项为 `None` 表示未接线，全零位串表示收到零 |
| `sim.vram(screen)` | 从左上角开始存储的像素或字符数据 |
| `sim.matrix(component)` | 无余辉列输入点阵的各行位串，从上到下，左列在前 |
| `sim.registers(component)` | Rust 引擎识别的寄存器堆，按编号返回位串，保留 `x` 和 `e` |

按条件刷新的面板可能在导线变化时保留上一帧。用 `observe=screen.signals` 绑定后，可把 `sim.read("Mark")` 读到的当前值与 `sim.received(screen)` 返回的[面板上次接收值](peripherals.md#检查显示器的刷新条件)比较。

这些查询读取当前稳定状态，不推进时钟，也不改工程。请在下一次动作前读出设备值。样本只保留已观察的端口。不支持的设备或布局报 `UNSUPPORTED_DEVICE`。
