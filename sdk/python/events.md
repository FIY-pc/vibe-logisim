# 这一拍收到了什么

要查握手发生在哪一拍，见[停在下一笔](#停在下一笔)。要查写入结果，见[按实例和地址检查 RAM](#按实例和地址检查-ram)。要解释坐标变了画面却没更新，见[检查显示器的刷新条件](peripherals.md#检查显示器的刷新条件)。

[握手示例](examples/handshake.py) 用寄存器和与门搭出一个接收器。发送端暂时用 Python 提供 A、A、B。前两个上升沿接收器还没准备好，后面连续接收。两个 A 之间数据线没有变化，仍然是两笔。

```sh
.venv-sdk/bin/python sdk/python/examples/handshake.py
```

预期在 T5、T7、T9 依次收到 A、A、B。例子同时检查总线和寄存器，关掉脚本后不会在工程里留下程序依赖。以下方法适用于工程、草稿和[桌面快照](desktop.md)的独立 `simulate()` 实验。

## 停在下一笔

假设已在 `observe` 里绑定了 `clk`、`Valid`、`Ready`、`Data` 和 `Last`。输入引脚如果也要读，记得把它加入观察。

```python
def received(e):
    return e.accepted("clk", "Valid", "Ready")

trace = []
s.watch(trace.append)
hit = s.next_event(limit=20, received=received)
word = hit.before.read("Data")
assert hit.after.read("Last") == word
```

- `received` 判断时钟上升沿之前 Valid 和 Ready 是否都明确为 1。也可用 `e.rising("clk")`、`e.falling("clk")` 和普通 Python 条件定义自己的事件。未知位不会被当作 1。
- `next_event` 从下一步开始寻找。可同时传多个命名条件，`hit.matches` 保留同一步命中的所有名称。一次命中交给所有观察者，重复读取和暂停不会消耗事件。下一次调用从这一步之后继续。
- `until("Ready", 1, limit=20)` 先检查眼下的值。等电平与等下一次接收的含义不同。上限内最后一步也算数。超出预算抛出 `WaitTimeout`，实验停在最后完成的位置，设备上已有的请求和应答都还在。
- `watch` 从登记后开始接收每次完成的动作，持续到实验结束。只关心接收时，可以在观察函数里用 `if received(e)` 筛选。默认不保存整段波形，示例里的 `trace` 由调用者保管。

默认每步推进一个内置时钟 tick。所有时钟一起走。有观察或响应程序时，`tick(n)` 和等待会逐 tick 处理，避免漏掉中间事件，长区间可能变慢。

如果 CLK 是输入引脚，可以自己给出动作。每个字典代表一次同时输入，消耗零个 tick。需要混合内置时钟时，用 `None` 表示一个 tick。传同一迭代器即可从上次停点继续。以下假定外部时钟初始为低。

```python
plan = iter([{"clk": 1}, {"clk": 0}, {"clk": 1}])
first = s.next_event(steps=plan, limit=3, rise=lambda e: e.rising("clk"))
second = s.next_event(steps=plan, limit=2, rise=lambda e: e.rising("clk"))
```

此时 `limit` 计算外层动作数。还需下一步但序列已结束时会抛出 `SDKError`，错误码为 `NO_STIMULUS`。没有内置时钟时，等待不会替输入脚生成时钟。

## 让一个程序暂时代答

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

这里假定 Req 保持到应答，Ack 和 Data 是给被测电路的输入。注册不会驱动一次电路。第一次动作可以先施加复位。之后每次 `set`、每个 tick 和 `reset()` 都会调用一次响应函数。空字典表示保持。每个输入只能交给一个响应函数，争用或越权写入会报 `DRIVE_CONFLICT`。

| 读数 | 时刻 |
| --- | --- |
| `e.before` | 本次动作之前的稳定点 |
| `e.after` | 电路对本次动作完成传播，尚未收到外部程序的回答 |
| `e.settled` | 各程序基于同一份记录返回的输入合并为一批，电路再次完成传播。响应函数内此项为 `None` |
| `e.inputs` | 用户本次 `set` 的输入。tick 和整局重启时为 `None` |

响应函数只能比较 `before` → `after`。观察函数和停点条件还检查 `after` → `settled`，一次动作内可能先上升又下降。`accepted` 要求使能信号在上升沿前已经为高。独立时钟随动作上升时检查 `before`，响应写回使时钟上升时检查 `after`。复位不计边沿。

这只检查协议。若时钟与数据同时改变，或有内部派生时钟、传播中的短脉冲，要另查接收端。仅凭相邻稳态无法证明内部实际采到了哪个值。

响应写入不会递归触发第二轮回调。所有回调都不能自行推进或关闭这次实验。各自的状态应当独立，勿靠另一个程序先写共享变量来决定结果。回填失败时，已执行的外部程序可能改变了状态。实验会保留原异常，此后用 `RESPONSE_FAILED` 拒绝继续读取和推进，需要重新建立实验和参与程序。

## 换成一张存储器电路

可以让另一个独立运行的电路代答。下面的同步存储器有外部时钟和异步复位，沿前采 Req、Addr，输出 Ack、Data。外层把上例的 `memory` 换成 `connect(ram)` 即可，`ram` 来自存储器电路自己的 `simulate()`，在整次实验中保持打开。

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

只转发时钟沿会漏掉两沿之间的复位。这个接法要求存储器自身用输入脚接收时钟，且双方在一次交换后即可稳定。更紧密的组合反馈应接进同一张电路。

`s.set(Reset=1)` 的后果由接线和模型决定。比如设备已经出队、应答还没交付，清掉 CPU 的等待位时是否也清掉应答有效位，要分别验证。`s.reset()` 会重启整次实验，回调通过 `e.restarted` 得知，也应重新初始化自己的状态。重启本身不计作时钟沿。

[失败记录](evidence.md) 能保留实际送入电路的各批输入，包括模型给出的应答。复验按原输入顺序执行，记录不含 Python 程序及其内部状态。换存储器或时延时，应当重新挂接参与程序，保留外生刺激和断言，让双方重新决定何时请求、何时应答。

## 上电时的输入

`circuit.simulate(initial={"Clock": 1, "D": 6})` 会在第一次传播前同时给根电路输入引脚写入初值。`Clock` 在这里是接到寄存器的一个输入引脚。它从一开始就是高电平，寄存器不会因此得到一次上升沿。在已经稳定的低电平上调用 `sim.set(Clock=1)` 则会产生上升沿。使用了 `drives` 时，初值的键应当使用已绑定的别名。

`sim.reset()` 回到启动时给定的初值，`sim.reset(initial={"D": 9})` 只在本次重启时改用另一组初值，省去的引脚取默认值。`sim.reset(initial={})` 可将本次重启的所有引脚还原到默认值。`sim.clocked` 指示该入口能否推进内置时钟。没有内置时钟仍可运行[外部输入序列](sequence.md)。

## 按实例和地址检查 RAM

[RAM 示例](examples/ram.py) 从空白工程放置两次 `Cell`，给实例标上 A、B。两块 RAM 共用一个时钟，地址端固定为 3，数据输入固定为 `0xA5`，各由自己的按钮控制写入。仅看数据端，两块 RAM 始终相同。要验证写入是否只发生在指定实例上，用 `sim.memory` 读取芯片内部的字。

用完整版或匹配的兼容包运行。示例接线需要解析原版 RAM 的端口。在解压版根目录执行 `./vibelogisim run --example ram ram.circ`，Windows 用 `.\vibelogisim.cmd`。省略新文件名时只用临时目录。程序保存接线，重开后才启动实验，写入的数据只在本次实验中有效。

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

从仿真入口 `project.main` 找到放置处，再经 `.inside` 进入。直接从 `project.circuit("Cell")` 查询只能得到共享定义，无法指定运行中的 A 或 B。这里按字读取地址 2、3、4，顺带检查两侧相邻地址。完整示例还在第一个上升沿前检查两处全零，再换 B 按下，推进到下个上升沿。此时 B 的地址 3 也应为 165，A 保持 165。

## 检查设备此刻收下的内容

上文的 `received(e)` 和 `memory(e)` 是示例自行定义的握手条件和响应函数。下面的 `sim.received` 和 `sim.memory` 是 SDK 提供的设备查询方法。

两份同名子电路可以分别操作。从运行入口沿实例选取按钮、RAM 或显示器。假设每个单元都有这三个元件，时钟接好，两个单元共用一个时钟。

```python
left, right = [part.inside for part in p.main.find("Cell")]
buttons = {"L": left.one("Button"), "R": right.one("Button")}
with p.simulate(drives=buttons) as sim:
    sim.set(L=1, R=0)
    at = sim.tick()
    values = sim.memory(left.one("RAM"), offset=3, count=2)
    screen = left.peripherals.displays.one()
    received = sim.received(screen)
```

- 同一批次的按钮和入口输入脚一起生效。子电路内部的引脚仍由父电路驱动。按钮不能写入 `initial`。
- `memory` 按字寻址，默认从 0 读一个，返回无符号整数元组。支持 RAM 和 ROM，每次 1 到 128 个字，越界整次失败。
- `received` 返回按显示器输入名索引的位串字典。刷新输入不变时保留上次接收值。无有效触发时整个结果为 `None`，单个输入未接线时该项为 `None`。全零位串表示收到了零。用 `observe=screen.signals` 绑定后，`sim.read("X")` 读取当前导线。见[两种刷新条件的对照](peripherals.md#检查显示器的刷新条件)。
- `matrix(component)` 读无余辉列输入点阵，返回从上到下各行的位串，左列在前。`registers(component)` 仅适用于 Rust 引擎已识别的寄存器堆，按寄存器编号返回位串。未知位和错误位保留为 `x` 和 `e`。不支持的设备或布局报告 `UNSUPPORTED_DEVICE`。
- 以上方法读取本次独立实验刚完成的稳定状态，不推进时钟，不修改工程。要保留这一刻的设备值，请在下一次输入或推进之前读出。样本仅保存已绑定的端口。
