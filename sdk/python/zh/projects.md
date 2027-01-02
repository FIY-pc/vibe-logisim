# 用 Python 打开、修改和保存 Logisim 工程

[English](../projects.md)

## 安装独立 Python 包

使用 Python 3.10 或更高版本。在虚拟环境里安装对应平台的 wheel，再试随包反相器。

```sh
python -m pip install vibelogisim
vibelogisim run --example inverter
```

预期输出 `A=0  Y=1` 和 `A=1  Y=0`。wheel 自带本地服务、示例和手册。安装后，无需桌面版、Java 或 Node.js 就能离线查看文件、检查接线、搭图并仿真受支持的电路。其他环境见[何时需要 Java](#何时需要-java)、[便携桌面包](#使用便携桌面包)和[从源码安装](#从源码安装)。

用 `python measure.py` 或 `vibelogisim run measure.py` 执行自己的脚本。脚本可直接导入 `vibelogisim`，按当前用户权限运行。只执行可信脚本。

| 想做什么 | 从这里开始 |
| --- | --- |
| 改一处并核对结果 | [修改并另存](#修改验证并另存) · [查找元件和端口](#查找元件和追踪信号) |
| 加支路，保护已有图面 | [接线](construction.md) · [核对改动](changes.md) |
| 处理未完成的图 | [局部改线](partial.md) · [单测或提取片段](fragments.md) |
| 只改子电路的一处实例 | [复用定义](reuse.md) · [寄存器组](../examples/register_bank.py) |
| 核对 RAM 写入或显示器刷新 | [读取指定实例](events.md) · [外设](peripherals.md) |
| 查看图面或记录仿真状态 | [导出原理图](#导出原理图) |
| 处理窗口里的未保存修改 | [连接工作台](desktop.md) · [标出一段接线](#标出一段接线) |
| 把结果交给别人 | [重放失败](evidence.md) · [比较两版](continuity.md) · [导出工程](export.md) |

`vibelogisim guide` 列出手册与示例。用 `vibelogisim guide --json` 找本机路径，`vibelogisim guide examples/repair` 看源码，`vibelogisim guide projects --lang zh` 读这篇中文指南。查类或方法用 `vibelogisim guide Simulation` 或 `vibelogisim guide Simulation.read`。交互式 Python 可用 `help(type(sim))` 或 `help(sim.read)`。完整签名见 [API](../api.md)。

## 从一个文件开始

已有 `.circ` 时，把最后两条命令换成自己的文件和电路名。手边没有文件时，在空目录执行全部三条命令。[修复示例](../examples/repair.py)先搭图并保存重开，让 `Y` 从跟随 `A` 改为跟随 `B`，保留 `Copy` 对 `A` 的连接，再次重开后核对四组输入。

```sh
vibelogisim run --example repair outputs.circ
vibelogisim inspect outputs.circ
vibelogisim inspect outputs.circ --circuit main --json
```

`inspect` 列出主图、引脚、子电路放置次数和声明的外部库。加 `--circuit` 还能看到该定义中的元件、编号、坐标和来源。它和 `Project.inspect(path)` 都只读磁盘文件，不加载第三方库。要查连通性、编辑或仿真，用 `Project.open(path)`。查看未保存内容需[连接原窗口](#接手打开的窗口)。

### 仿真前检查接线

```sh
vibelogisim check outputs.circ
vibelogisim check outputs.circ --circuit main --json
```

省略用例文件时，`check` 和 [`Project.check()`](../api.md#projectcheck) 用内置读图器检查所有本地定义，包括未使用的电路。用 `--circuit` 或 `doc.check(circuit="main")` 单查一张。草稿应用前用 `draft.check()`。

先看 `report.ok`，再按 `report.diagnostics` 中的电路、元件编号、端口和位号定位。静态检查可发现悬空输入、位宽冲突、多驱动和缺失的子电路。共享三态总线可能只产生警告，仍需验证使能条件。

静态检查无需 Java 或仿真。命令行在此模式下拒绝外部库，遇到不支持的元件会报告 `INCOMPLETE`。只有提供用例文件后才能用 `--engine`、`--before` 和 `--trust-libraries`。

### 核对输出

保存为 `cases.json`，也可以粘到桌面「仿真 → 电路测试 → 核对用例」。

```json
[
  {"inputs": {"A": 0, "B": 1}, "expected": {"Copy": 0, "Y": 1}},
  {"inputs": {"A": 1, "B": 0}, "expected": {"Copy": 1, "Y": 0}}
]
```

```sh
vibelogisim check outputs.circ cases.json
vibelogisim check outputs.circ cases.json --engine rust --circuit main --json
```

两组都应通过。每组向量独立从上电开始。要在步骤间保留状态，改用[时序检查](sequence.md)。用 `--circuit NAME` 选择子电路。用例已经指定电路时，二者须同名。

`inspect`、`diff` 和文件版 `check` 加 `--json` 后向标准输出写一个对象。

| 退出码 | 结果 |
| --- | --- |
| 0 | `ok: true`。查看或比较完成，或检查全部通过且可比。成功比较也可能有差异。 |
| 1 | `ok: false`。检查有错、未完成、缺少预期、用例未全过或部分结果不可比。 |
| 2 | `ok: false`。参数、文件或运行出错，附 `error.code` 和 `error.message`。 |

## 修改、验证并另存

前面 `repair` 命令生成的文件已经修好。另建一份 `inputs.circ`，让 `A` 同时驱动两个输出。

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    a = c.input("A", (60, 80))
    c.input("B", (60, 180))
    c.connect(a, c.output("Copy", (260, 80)))
    c.connect(a, c.output("Y", (260, 180)), tap_x=160)
    p.apply(draft)
    p.save("inputs.circ")
```

只改 `Y`。改线前核对原接法，再在草稿里试遍四组输入。`apply` 前失败不会改变工程。

```python
from itertools import product
from vibelogisim import Project

with Project.open("inputs.circ") as project, project.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    if not c.same_net(y, c.pin("A").out):
        raise ValueError("Unexpected initial wiring")
    c.replace_input(y, c.pin("B").out)
    with draft.simulate() as sim:
        for a, b in product((0, 1), repeat=2):
            frame = sim.set(A=a, B=b)
            if (frame.read("Copy"), frame.read("Y")) != (a, b):
                raise ValueError(frame)
    project.apply(draft, title="Connect Y to B")
    project.save("repaired.circ")
```

用同一份用例对照原件和保存后的副本。

```sh
vibelogisim check repaired.circ cases.json --before inputs.circ --json
vibelogisim diff inputs.circ repaired.circ
```

这两组输入能区分 `A` 和 `B`，预期都从失败变为通过。`--before` 独立检查两份文件并报告修复、退步和不可比项。[结构比较](changes.md)会列出改变的驱动和走线。

### 何时写入磁盘

- 草稿只供试改。退出时丢弃未应用的修改。`project.apply(draft)` 关闭草稿，在文件工程内存中产生一笔可 `undo()`、`redo()` 的修改。关工程不会自动保存。
- `project.save()` 写回当前路径。新工程必须指定文件名。已有工程用 `project.save("copy.circ")` 在同一目录新建文件并切换到新路径。不会覆盖同名的其他文件。要带上素材和库，请[导出工程](export.md)。
- 另一份草稿已应用时，原草稿即过期。即使撤销回相同字节也一样。磁盘文件或依赖变动后请重新打开核对。
- 同一草稿里继续放置和接线时，可保留元件、端口和位引用。改配置或子电路引脚后重新取端口。原址换件、重叠歧义或分离定义会使相关引用失效。导线只在当前修订有效。应用、撤销、重做或重开后重新选取。不同草稿的引用不能混用。

按 `SDKError.code` 区分 `NOT_FOUND`、`AMBIGUOUS`、`STALE_REVISION`、`EXTERNAL_CHANGE`、`LIBRARIES`、`REWIRE` 和 `UNKNOWN` 等错误。外部库可能执行 Java 代码。只有确认依赖可信后，才给 `Project.open` 传 `trust_libraries=True` 或给支持的命令加 `--trust-libraries`。

批量处理时，每份文件各用一个 `with Project.open(path) as project:` 块。退出时关闭该工程的草稿和仿真。SDK 最多保留一个空闲服务，下一份文件仍从磁盘读取。并行打开的工程、桌面连接和显式信任外部库的工程各用独立服务。Python 退出时释放空闲服务。

## 共享一份用例

从桌面「核对用例」选择「导出用例…」，或用 Python 创建 [`CircuitTest`](../api.md#circuittest)。每份文件指定一张电路，记录输入和预期。跨工程比较时优先用共同的引脚标签。

```python
from vibelogisim import CircuitTest, Vectors

test = CircuitTest("main", Vectors([
    {"inputs": {"A": 0, "B": 1}, "expected": {"Y": 1, "Copy": 0}},
    {"inputs": {"A": 1, "B": 0}, "expected": {"Y": 0, "Copy": 1}},
]))
test.save("outputs.json")
```

```sh
vibelogisim check outputs.circ outputs.json
vibelogisim run --example batch outputs.json inputs.circ repaired.circ
```

批量示例逐份检查。这里 `inputs.circ` 有意失败，`repaired.circ` 通过，整批退出码为 1。标准输出每行一个 JSON，用参数顺序区分同名文件，并报告 `passed`、`failed`、`incomplete` 或 `error`。可将失败项的 `example` 单独存为 JSON 复现。完整回归请保留原用例。示例不授予加载外部库的权限，也不隔离不可信的提交。

工作台会按名称找图，无需预先切换。用例从该定义初态开始，不带父图实例上下文和现场时钟。

同一段输入要核对多套预期时，用 `actual = case.run(circuit)` 测一次，逐个调用 `actual.check(other)`。要看同一步里被覆盖的赋值，用 `case.run(circuit, actions=True)`。用 `case.with_reference(fn)` 从输入独立生成预期。见[步内动作和参考程序](timing.md#一个步骤里有多次赋值)。

只改预期时，`report.with_expected("Y", {1: 0})` 可以在时序报告上修改一处，保留其他检查和读数，关掉工程后也能用。改过电路则调用 `report.sequence.check(new_circuit)` 重新测量。要交给另一个程序[重放](evidence.md#复验的边界)，先保存待测版本，再用 `Project.open` 打开并测量。保存不会把旧草稿读数关联到新文件。

## 查找元件和追踪信号

`project.circuits` 列出所有定义，`project.circuit(name)` 取一张。文件工程按需读取接线，查看边界或自动布线时才需要完整外形。

| 想知道什么 | 查看方法 |
| --- | --- |
| 图上有什么 | `c.components`、`c.wires`、`c.width_errors`。用 `c.find("Pin", label="A")` 取全部匹配，或按 `at=(x, y)`、按键 `key` 和原始属性过滤。`c.one(...)` 要求恰好一个匹配。 |
| 元件来自哪里 | `part.origin` 区分 `builtIn`、`local`、`library` 和 `unknown`。按名字查找时先核实来源。`c.pin("A")` 和默认引脚绑定只认内建元件。 |
| 哪些属性能改 | [`part.properties()`](../api.md#componentproperties) 给出当前配置的有效值和可编辑性。`part.attributes` 查看文件中已存字段。 |
| 端口怎么选 | `part.ports` 给出序号、位宽、方向、角色和位置。`part[0]` 取第一个端口，`part["D"]` 精确匹配角色或提示，`part.out` 要求唯一输出。 |
| 这一位连到哪儿 | `port[0].contacts` 列出最低位全部接点，包含自己和无源接点。`c.same_net(a, b)` 核对整条总线的位序。网络编号只在本页本次观察中有效。 |

例如 `c.adjacent(rom.address, kind="Splitter", end="trunk").one().branch(0)` 从 ROM 地址端沿总线找到分线器第一支。用 `ram["clock"]` 取时钟脚，`c.adjacent(clk, kind="RAM", end="clock")` 查接到该时钟的 RAM。

分离总线 RAM 端口依次是 `dataOut`、`address`、`chipSelect`、`load`、`clear`、`clock`、`store`、`dataIn`。ROM 有前三个。合并总线 RAM 用双向 `data` 代替 `dataOut`，没有 `store` 和 `dataIn`，异步型也没有 `clock`。这些角色仅用于已识别的实现。

### 接线和移动

- 增加负载时，用 `c.signal("A")` 找源，再用 `c.connect(source, target)`。已占用的输入用 `c.replace_input(target, source)`。两者都核对其他逐位连接，不移动元件。已逐位同序且驱动唯一时，保留原线和修订。
- 用 `tap`、`via`、`tap_x`、`tap_y`、`x`、`y` 或 `first` [指定走法](construction.md)。两种操作都可放进 `c.route()` 批量安排。共享接点、驱动不唯一、双向端口或位宽不明时可能拒绝。[别处的位宽错误](partial.md)可以保留。
- `moved = part.move((20, 0))` 按偏移移动元件。`c.move([part, wire], (20, 0))` 一次移动多个对象，移动后重新选取。默认保留接线，无法核对则整次失败。要留下原线用 `detach=True`。
- 直接画图可用 `c.place("Pin", (80, 80), library="#Wiring", label="A")`、`c.connect((80, 80), (180, 80))`、`part.update(label="A1")` 和 `c.remove(*objects)`。属性用文件中的字符串格式。主动写未知属性会使本次操作失败，包括整批 `draw`。原文件中的未知字段仍保留。按坐标画线允许中途未接完，最后须核对。

## 写一个定义，放两次

`draft.add_circuit` 创建本地定义。函数可以返回它，供同一草稿里的其他电路放置。下例两处共用同一个反相器设计。

```python
from vibelogisim import Project

def inverter(draft):
    cell = draft.add_circuit("Invert")
    a = cell.input("D", (70, 100))
    q = cell.output("Q", (280, 100))
    gate = cell.place("NOT Gate", (180, 100), library="#Gates")
    cell.connect(a, gate.inputs[0])
    cell.connect(gate.out, q)
    return cell

with Project.new() as p, p.edit() as draft:
    top = draft.main
    cell = inverter(draft)
    for name, y in (("A", 100), ("B", 200)):
        data = top.input(name, (70, y))
        out = top.output("Y" + name, (380, y))
        unit = top.place(cell, (230, y), label="U" + name)
        top.connect(data, unit["D"])
        top.connect(unit["Q"], out)
    with draft.simulate() as run:
        frame = run.set(A=0, B=1)
        assert (frame.read("YA"), frame.read("YB")) == (1, 0)
    p.apply(draft)
    p.save("inverters.circ")
```

`input(name, at, width=1)` 和 `output(name, at, width=1)` 返回定义内部的端口。位宽是 1–32 的整数。输入脚默认关闭三态，可直接用于 `simulate`。实例上同名端口的方向与内部相反。

要指定引脚朝向和标签位置，可写 `c.input("A", (80, 160), facing="north", labelloc="south")`。两项都支持 `north`、`south`、`east`、`west`，批量绘制也适用。

- `unit.inside` 沿具体实例观察，`unit.definition` 取得所有放置共享的定义。只改一处时先用 `unit = unit.specialize("Separate")`。从主图开始可以[分离嵌套实例](reuse.md)。重叠歧义、悬空引用和专用外设绑定可能阻止复制。
- 对已有实例的定义，SDK 核对引脚身份、位置、方向、位宽和索引。会破坏原绑定时抛出 `INTERFACE`，草稿不变。新端口须保持空闲。
- 自定义封装和受影响实例的重接需要 [Java](#何时需要-java)。例如 `cell.set_symbol({"D": (100, 140), "Q": (220, 140)}, anchor=(100, 140), shapes=[dict(tag="rect", x=100, y=100, width=120, height=80)])` 定义一个矩形。SDK 会检查父图接线和重叠。修改后要重新取实例端口。

试试 `vibelogisim run --example register_bank bank.circ --count 3 --falling 2`。[寄存器组示例](../examples/register_bank.py)保存重开后，只把第二路改为下降沿采样并复验。省略两个选项时搭 32 路共时钟的四位寄存器，修改第 17 路。每次选一个新文件名。

## 选择内置元件

独立包可以在受支持的配置下放置、接线和修改下列元件。遇到陌生变体时先检查库名和属性拼写。

| 库 | 元件 |
| --- | --- |
| `#Wiring` | Pin、Tunnel、Clock、Constant、Power、Ground、Splitter、Probe、Bit Extender |
| `#Gates` | NOT Gate、Buffer、AND Gate、OR Gate、NAND Gate、NOR Gate、XOR Gate、XNOR Gate、Odd Parity、Even Parity、Controlled Buffer、Controlled Inverter |
| `#Plexers` | Multiplexer、Demultiplexer、Decoder、Priority Encoder、BitSelector |
| `#Arithmetic` | Adder、Subtractor、Multiplier、Divider、Negator、Comparator、Shifter、BitAdder、BitFinder |
| `#Memory` | Register、Counter、D Flip-Flop、T Flip-Flop、J-K Flip-Flop、S-R Flip-Flop、RAM、ROM |
| `#I/O` | Button、LED、Hex Digit Display、7-Segment Display、DotMatrix |
| `#Base` | Text |

寄存器、计数器和触发器支持上升沿或下降沿。旧文件中的计数器和触发器沿用原布局。RAM 和 ROM 支持 2–16 位地址、1–32 位数据。RAM 须显式指定 `bus="separate"`。用 `rom.load(words)` 加载 ROM。运行 `vibelogisim run --example ram` 核对[两份独立存储实例](../examples/ram.py)。

Probe 从信号取得位宽，静态端口的 `width` 为 `None`。可用 `c.wire(source.location, probe[0].location)` 沿直线接入。Text 保留文字和字体。无界面时外框为估算值，留白请在目标机器核对。

分线器建议逐位指定。省略的映射会套用原版默认值，可能打散连续字段。下例把低 8 位分给数据，高 2 位分给操作码。

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    split = c.place("Splitter", (240, 120), library="#Wiring", incoming="10", fanout="2",
                    **{f"bit{i}": "0" if i < 8 else "1" for i in range(10)})
    data, opcode = split.branch(0), split.branch(1)
    assert (data.width, opcode.width) == (8, 2)
```

普通按钮用 `library="#I/O"`。两种显存屏见[逐个写入像素或字符](peripherals.md#逐个写入像素或字符)。自定义面板在本地校验，无需 Node.js。用 `vibelogisim run --example peripherals` 比较刷新方式。

## 驱动并观察

每次 `simulate()` 从上电初态独立启动，固定入口、实例路径和修订。单测定义用 `project.circuit("unit").simulate()`。要看装入父图后的状态，仿真父图并沿 `inside` 取观察点。

下例中请求和时钟同时为高时 `Ready` 有效。驱动父图输入，观察子图输出，再等时钟的下一个上升沿。

```python
from vibelogisim import Project, WaitTimeout

with Project.new() as p, p.edit() as draft:
    cell = draft.add_circuit("unit")
    req = cell.input("Request", (60, 80))
    clk = cell.input("Clock", (60, 160))
    gate = cell.place("AND Gate", (210, 120), library="#Gates", inputs="2")
    cell.connect(req, gate.inputs[0])
    cell.connect(clk, gate.inputs[1])
    cell.connect(gate.out, cell.output("Ready", (300, 120)))

    top = draft.main
    request = top.input("Request", (60, 100))
    clock = top.place("Clock", (60, 180), library="#Wiring")
    unit = top.place(cell, (240, 100))
    top.connect(request, unit["Request"])
    top.connect(clock.out, unit["Clock"])

    probes = {"ack": unit.inside.pin("Ready"), "clk": clock.out}
    with draft.simulate(drives={"req": request}, observe=probes) as s:
        s.set(req=1)
        try:
            hit = s.until("ack", 1, limit=1000)
            print(s.engine, hit.ticks, hit.bits("ack"))
            edge = s.next_edge("clk", limit=100)
            print(edge.before.signals, edge.after.signals)
        except WaitTimeout:
            print(s.sample)
```

默认按引脚标签、按钮按键或标题绑定。重名时显式提供 `drives` 和 `observe`。可驱动入口电路输入引脚，或选择具体实例中的按钮和鼠标。输入和等待值须为位宽内的无符号整数，最多 32 位。

| 操作 | 含义 |
| --- | --- |
| `s.set(A=1, B=0)` 或 `s.set({"A": 1})` | 检查后一起传播。两次调用各自稳定。 |
| `s.tick(n)` | 所有内置时钟共同推进 n 个物理 tick。时钟来自输入脚时用 `set` 驱动。 |
| `s.sample`、`s.bits(name)`、[`s.read(name)`](../api.md#simulationread) | 读取最近稳定样本，不推进。位串保留未知和错误位，含这些位时不能读成整数。 |
| [`s.memory(ram, offset, count)`](../api.md#simulationmemory) | 读取该实例 RAM 或 ROM 的 1–128 个字。 |
| [`s.received(display)`](../api.md#simulationreceived) | 读取显示器最近接收的输入，可能与[当前导线值](../examples/peripherals.py)不同。 |
| `s.until(name, value, limit=n)` | 先查当前稳定点，再逐 tick 检查，含最后一拍。 |
| `s.until_change(name, limit=n)` | 从下一拍起检测整条信号变化，包括未知位。 |
| `s.next_edge("a", "b", edge="rising", limit=n)` | 返回边沿前后样本和同拍命中的所有信号。下降沿用 `falling`。 |
| `s.reset()` | 重启到上电初态 T0。测试电路自己的复位脚用 `set`。 |

`WaitTimeout` 超时后留在最后一拍，可继续运行。边沿比较相邻稳定样本，可能看不到一次传播内的窄脉冲。只看边沿无法确定寄存器实际采到的值。见[时序检查](timing.md)和[握手示例](../examples/handshake.py)。

用上下文管理器释放实验，在启动它的线程依次操作。不可变样本可传给其他线程。文件草稿继续编辑时，旧实验保留原修订。桌面改图后请重取快照并启动新实验。输入和时钟不会修改或保存图纸。

## 导出原理图

把 [inverter.circ](../examples/inverter.circ) 复制到空目录。先看接线，再把输入 `A` 设为 1，检查通往 `Y` 的导线是否为低电平。安装 wheel 后即可离线出图，无需工作台、图形环境、Java 或 Node.js。

```sh
vibelogisim render inverter.circ -o layout.svg
vibelogisim render inverter.circ --set A=1 -o high.png --json
```

- 选一个未占用的 `.png` 或 `.svg` 文件名。`--scale` 可取 1 到 4，默认 2。
- 用 `--circuit 名称` 指定电路定义。可重复使用 `--set 名称=值` 设置带标签的输入引脚或按钮。按钮重名时可用绑定键。
- 传入 `--set` 或 `--ticks` 会启动一次新的 Rust 仿真，同时设置各路输入，再推进指定的时钟拍数。`--ticks 0` 查看上电状态。推进正数拍需要内置时钟。

### 用 Python 记录当前帧

```python
from vibelogisim import Project

with Project.open("inverter.circ") as doc:
    doc.main.render("wiring.svg")
    with doc.simulate(engine="rust") as sim:
        sim.set(A=1)
        frame = sim.render("state.png")
        print(frame["ticks"], frame["width"], frame["height"], frame["notes"])
```

`doc.render(...)`、`draft.render(...)` 和 `circuit.render(...)` 画静态定义。`sim.render(...)` 从这次仿真启动时的修订读取同一帧的导线电平、引脚读数和显存，不推进时钟、不应用修改，也不保存电路。有多个相同芯片时，用 `circuit=chip.inside` 查看指定实例。

返回值里的 `notes` 列出图面简化之处。自定义面板显示引脚和边框，不执行表达式或加载外部图片。缺字时在方括号内显示 Unicode 码位。遇到不支持的元件可能无法出图。需要原版符号或高亮接线时，见[标出一段接线](#标出一段接线)。

## 何时需要 Java

能查看的图不一定能直接编辑或仿真。例如按行输入、行列选择或带余辉的点阵，以及三态奇偶门都能编辑，运行时仍需原版。合并总线 RAM、自定义工具默认值或未支持的布局可能在编辑时就需要原版。同页其他元件也可能影响端口或外形查询。

使用 JDK 17+，确保 `PATH` 能找到 `java` 和 `javac`。启动 SDK 前，将对应变量设为可信运行文件的**绝对路径**，保留原文件名和扩展名。

| 电路来源 | 所需运行文件 |
| --- | --- |
| 2.16 或 2.7.1 | `VIBE_LOGISIM_JAR` 指向 Logisim-ITA 2.16 |
| 2.15 | `VIBE_LOGISIM_LEGACY_JAR` 指向 Logisim-ITA 2.15 |

桌面包只附带 2.16。独立 wheel 附带桥接源码，首次使用时编译。指定匹配的 JAR 后，普通属性和端口查询也可能用到 Java。请确认同一环境里有可用的 JDK。

`engine="auto"` 在启动时检查入口电路及可达子电路。受支持的 2.7.1、2.15 和 2.16 电路通常由 Rust 运行。未引用的页无需仿真。有些元件或采样时序需要对应的 Java 引擎，例如逻辑门产生的时钟。非标准运行文件也可能改变引擎选择。

可显式要求 `engine="rust"` 或 `engine="compatibility"`。同一实验不会中途换引擎。用 `s.engine` 和 `s.revision` 核对实际运行对象。运行文件缺失、输入无效或仿真出错都可能中止实验。

## 标出一段接线

用 `picture()` 高亮接线需要 [Java 兼容环境](#何时需要-java)，工作台可以关着。将 [inverter.circ](../examples/inverter.circ) 复制为 `example.circ`。本机电路在 `vibelogisim guide examples/inverter --json` 所列脚本旁。下例高亮通往 `Y` 的导线，标出反相器输出端。

```python
from vibelogisim import Project

with Project.open("example.circ") as doc:
    c = doc.main
    out = c.one("NOT Gate").out
    info = c.picture("output.png", highlight=out.wires, mark=out)
    print(info["revision"], info["focus"]["items"])
```

`highlight` 和 `mark` 都接受单个元件、端口、线段或这些对象组成的可迭代对象。可单独标记空端。两项都省略时画整张图。输出须为新路径。要在图上看读数，用[实测行配图](desktop.md#让报告里的图与读数相符)。

草稿和直接接入的桌面文档也能出图。要画某个实例，沿 `inside` 进入后再选择。`info["focus"]` 记录标出的对象、所在定义、入口和实例路径。一次最多 128 个对象、64 层实例。跨工程、草稿或实例时分别出图。应用后重新选取。

## 接手打开的窗口

`Project.open(path)` 读取磁盘文件。命令行 `vibelogisim open outputs.circ --app /absolute/path/to/app` 走工作台平常的打开流程。指定桌面程序的绝对路径，或设置 `VIBE_SDK_APP`，也可用便携版启动脚本。恢复记录可能比磁盘文件更新。启动应用不会接管已有窗口。

检查未保存的修改时，先启用[桌面访问](desktop.md)并在窗口打开 `outputs.circ`。

```sh
vibelogisim live list --json
vibelogisim live check cases.json --file outputs.circ --before outputs.circ --json
```

`--file` 只筛选窗口，`--before` 读取磁盘文件。多个窗口匹配时，按列表改用 `--window ID`。找不到工作区或访问被拒时会报错。

- 用例结果的 `origin` 区分 `file`、`desktop`、`draft` 和内存中的独立修改 `memory`。`dirty` 记录修改状态。核对 `document`、`revision`、`dependencies`、`engine`、`targets` 和 `completed`，确认测了哪个版本、哪些端口和是否跑完。
- 直接接入桌面文档后，用 [`doc.sample(ids)`](../api.md#attachedprojectsample) 读取同一帧。省略 ID 时读取当前实例，最多 2,048 个元件。没有匹配帧时 `available` 为假。`doc.signals()` 可以分页，跨页时钟仍可推进。显示器的 `display` 按端口顺序记录已接收的位，`ports` 是当前输入。
- 收到 `VL#` 引用时，[`Project.reference(text)`](desktop.md#查看复制时的选区) 读取复制时的选区和已有读数。`Project.attach(reference=text)` 接手前核对原窗口、文档和修订。用 [`Client.location`](desktop.md#让读者回到图中) 生成返回图中原处的本机链接。

## 使用便携桌面包

在 Linux 解压目录用 `./vibelogisim` 替换 `vibelogisim`，Windows PowerShell 用 `.\vibelogisim.cmd`。便携版 `inspect` 无需安装 Python，工作台也可以关着。

```sh
./vibelogisim inspect board.circ
./vibelogisim inspect board.circ --circuit main --json
```

运行 Python 脚本需要本机 Python 3.10+。在 Linux 便携包根目录可这样导入随包 SDK。

```sh
PYTHONPATH="$PWD/resources/workbench/sdk/python" python3 -B script.py
```

模块按安装位置查找配套程序。显式指定 `VIBE_SDK_APP` 或 `VIBE_SDK_BIN` 时，由调用者提供配套的程序和环境。

## 与 Node.js 程序交换文件

桌面与宿主的 Node.js 绑定也提供 `Project`、`Client`、`Desktop`、`Vectors` 和 `Sequence`。两边可交换保存后的电路、用例和失败记录。草稿、实验和端口对象只在各自工作区有效。重开后按引脚、实例和端口重新定位。

Python 的 `tap_x` 和 Node 的 `tapX` 都指定分支列。多处可选时返回 `AMBIGUOUS`。服务和绑定要用配套版本。

## 从源码安装

开发时准备 Python 3.10+、Node.js 24（24.15.0 或同系列更高版本）、npm、Rust 工具链和 JDK 17+。在仓库根目录执行，虚拟环境和输出均使用新路径。

```sh
npm ci
npm run setup
cargo build --locked -p vibe-circuit-sdk
python3 sdk/python/install.py .venv-sdk
.venv-sdk/bin/python sdk/python/examples/repair.py outputs.circ
```

Windows 用 `py -3` 和 `.venv-sdk\Scripts\python.exe`。安装脚本通过 uv 或 venv 和 pip 建环境，复制本机构建的服务、2.16 运行文件和 Java 桥源码，再实际搭图、保存重开并核对四组输入。虚拟环境仅供本机使用。修复示例省略输出路径时使用临时目录。

可编辑安装时先构建服务，再在已有环境执行 `python -m pip install -e sdk/python`。源码优先从 `target/debug` 查找 `vibe-sdk`，其次是 `target/release`。自定义构建路径时，设 `VIBE_SDK_BIN` 为可信程序的绝对路径。连接工作台另需兼容的桌面程序。

### 运行源码测试

```sh
cargo test -p vibe-circuit-sdk -p vibe-circuit-services -- --include-ignored
.venv-sdk/bin/python -m unittest discover -s sdk/python/tests -v
```
