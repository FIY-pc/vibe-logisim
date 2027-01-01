# 用 Python 打开、修改和保存电路

[入门](README.md) · [从源码安装](#从源码安装) · [时钟与测量](sequence.md) · [API](api.md)

已有自己的 Python 程序时，将便携包里的 `resources/workbench/sdk/python` 加入模块搜索路径，即可直接 `from vibelogisim import Project, Sequence`。例如在 Linux 便携包根目录运行 `PYTHONPATH="$PWD/resources/workbench/sdk/python" python3 -B script.py`。库会从自身所在的安装目录查找配套程序。显式指定 `VIBE_SDK_APP` 或 `VIBE_SDK_BIN` 时，使用调用者提供的服务和环境。

用[直连线示例](README.md#先跑一条直连线)检查后，即使关掉工程，仍能在这个程序里用 `report.with_expected("Y", {1: 0})` 只改一处预期，得到新报告。保留其他检查，复用原读数。改过电路则用 `report.sequence.check(new_circuit)` [重新验证](timing.md)。

想把失败交给另一个程序[重放](evidence.md#复验的边界)时，先保存要检查的版本，再用 `Project.open` 打开它并测量。上面在草稿里采集的读数可用于复判，保存草稿不会把旧读数关联到新文件。

## 按问题找入口

| 想弄清什么 | 从这里开始 |
| --- | --- |
| 想改元件，哪些属性在当前配置下可写 | [Component.properties](api.md#componentproperties) · [修改与验证](#修改验证保存) |
| RAM 写请求已经发出，哪个实例存进去了 | [按字读取](api.md#simulationmemory) · [两个实例对照](examples/ram.py) |
| 导线上坐标变了，显示器为什么没动 | [当前信号](api.md#simulationread) · [最近接收](api.md#simulationreceived) · [两种刷新方式](peripherals.md) |
| 想看打开的画布，而不想重跑电路 | [同一帧读取](api.md#attachedprojectsample) · [连接原窗口](desktop.md) |

在终端用 `vibelogisim guide` 列出本机手册和示例，`vibelogisim guide Simulation` 看一类对象，`vibelogisim guide Simulation.read` 只看一个方法。交互式 Python 中可用 `help(type(sim))` 或 `help(sim.read)`。从脚本开始时，`vibelogisim run --example peripherals` 在临时目录比较两种刷新方式，`vibelogisim run --example ram` 检查两份实例的存储内容。这两个示例只需安装独立包即可运行。

收到画布上复制的 `VL#` 引用时，用 [`Project.reference(text)`](desktop.md#查看复制时的选区) 读取当时的位置和已有读数。用 `Project.attach(reference=text)` 接手前会核对原窗口、文档和修订。

解释接线时，用 [`c.picture`](#标出一段接线) 把导线和具体端口画在同一张局部图上。要让读者能回到工作台的原处，用 [`Client.location`](desktop.md#让读者回到图中) 给这段说明配一个本机链接。

[给已有电路加一条支路](construction.md)　用 `c.signal("A")` 找来源，`c.connect(source, target)` 自动接线。可用 `tap_x` 指定分支列，`x` 或 `y` 指定转向位置，`with c.route() as r` 一起安排多条线。

[在旧线上插入元件、核对改动范围](changes.md)　`c.insert_before(...)` 只改一个接收端。`before = c.snapshot()` 后可用 `before.diff(c)` 查看元件、驱动和走线变化，或 `before.assert_preserved(c, rewire=target)` 保护其余部分。磁盘上的两版可直接用 `vibelogisim diff old.circ new.circ`。

## 与 Node 程序交换文件

桌面与内部宿主使用的 Node.js 绑定也提供 Project、Client、Desktop、Vectors 和 Sequence。两个程序可交换保存后的电路、测试用例和失败记录。草稿、实验与端口对象仅在各自的工作区中有效。接收方打开文件后，通过输入输出名、实例和端口重新定位。同一个服务接受 Python 的 `tap_x` 与 Node 的 `tapX` 表达的分支列，遇到多个可选位置返回 `AMBIGUOUS`。服务与绑定需要使用配套版本。

## 使用独立 Python 包

使用 Python 3.10 或更高版本，在自己的虚拟环境中安装对应平台的 `vibelogisim` wheel。安装好后，换到工程所在目录即可运行命令。

```sh
python -m pip install vibelogisim
vibelogisim run --example inverter
vibelogisim inspect board.circ
vibelogisim check board.circ
```

wheel 含可执行服务和本机手册。查看工程、静态检查、用 Rust 仿真支持的电路和搭建基本逻辑电路，无需安装桌面版、Java 或 Node.js。用 `vibelogisim guide Project.check` 查看检查方法。

搭一个寄存器组可以从 `vibelogisim run --example register_bank bank.circ --count 3 --falling 2` 开始。这个命令会保存电路，再用 Rust 检查第二个寄存器在下降沿采样。运行 `vibelogisim run --example ram` 可核对同一子电路的两份 RAM 是否各自保存数据。

常用元件可以直接放置、接线和修改。

- 寄存器、计数器、D / T / J-K / S-R 触发器支持上升沿或下降沿。旧格式的计数器和触发器沿用原文件的布局。
- ROM 和 RAM 支持 2 到 16 位地址、1 到 32 位数据。RAM 必须显式指定 `bus="separate"`，让读写各走一组数据线。用 `rom.load(words)` 写入 ROM 内容。具体接法见 [RAM 示例](examples/ram.py)。
- 算术库支持 Adder、Subtractor、Multiplier、Divider、Negator、Comparator、Shifter、BitAdder 和 BitFinder。普通按钮用 `library="#I/O"` 放置 Button。显存像素屏和字符显存屏见[按地址写入](peripherals.md#逐个写入像素或字符)。
- `#Wiring` 支持 Splitter、Probe 和 Bit Extender。Probe 从连接的信号取得位宽，静态端口的 `width` 为 `None`，可用 `c.wire(source.location, probe[0].location)` 沿直线接入。
- `#Plexers` 支持 Multiplexer、Demultiplexer、Decoder、Priority Encoder 和 BitSelector。`#Gates` 还可放置 Controlled Buffer、Controlled Inverter、Odd Parity 和 Even Parity。
- `#I/O` 支持 LED、Hex Digit Display、7-Segment Display 和普通 DotMatrix。`#Base` 中的 Text 按原样保存文字与字体。无界面时文字外框为估算值，留白请以目标机器上的字体为准。

拆指令总线时，建议逐位指定分支。原版读入省略的位映射时会套用默认值，结果可能和预期的连续分组不同。例如，下面把低 8 位分给数据口，高 2 位分给操作码。

```python
split = c.place("Splitter", (240, 120), library="#Wiring", incoming="10", fanout="2",
                **{f"bit{i}": "0" if i < 8 else "1" for i in range(10)})
data, opcode = split.branch(0), split.branch(1)
assert (data.width, opcode.width) == (8, 2)
```

建图和仿真的支持范围有区别。例如，按行输入、行列选择或带余辉的点阵，以及三态奇偶校验门都可以编辑，运行时仍需原版。合并总线 RAM、自定义工具默认值或尚未支持的布局可能在编辑时就需要原版。遇到陌生的变体，先检查库名和属性拼写。

需要原版编辑或仿真时，将 `VIBE_LOGISIM_JAR` 设为可信的 Logisim-ITA 2.16 运行文件的绝对路径，保留原文件名和扩展名，并确保系统能找到 JDK 17 或更高版本的 `java` 和 `javac`。2.15 文件需要原版时使用 `VIBE_LOGISIM_LEGACY_JAR` 指向相应版本。查看工作台里未保存的改动需要连接桌面版。

## 从一个文件开始

Linux 便携版在解压目录执行以下命令。Windows 用 PowerShell，把 `./vibelogisim` 换成 `.\vibelogisim.cmd`。先看一份 `.circ`，无需 Python，工作台也可以关着。

```sh
./vibelogisim inspect board.circ
./vibelogisim inspect board.circ --circuit main --json
```

第一行列出入口、每张图的输入输出、子电路放置次数和声明的外部库。第二行把指定定义的元件、编号、坐标和来源一起返回。请将 `main` 换成实际电路名。这里读的是磁盘文件，不加载第三方库，不检查连通性。要接手窗口里还没保存的改动，请使用[工作区连接](desktop.md)。

运行 Python 代码需本机 Python 3.10+。便携版已带开发库。先在空目录选择一个新文件名，第一条命令会从零搭电路、保存重开，把 Y 的来源从 A 改为 B，同时保住 Copy 对 A 的连接，并核对四组输入。

```sh
./vibelogisim run --example repair outputs.circ
./vibelogisim inspect outputs.circ
./vibelogisim open outputs.circ
```

`open` 使用工作台平常的打开流程。它不会连接或接管已开的窗口。同一路径如有未保存的恢复记录，打开后可能看到比磁盘更新的内容。外部库可能执行代码。先核实来源，可信时可给 `open` 或带用例文件的 `check` 加 `--trust-libraries`。脚本按当前用户权限在本机运行，只运行可信脚本。

## 仿真前检查接线

```sh
vibelogisim check outputs.circ
vibelogisim check outputs.circ --circuit main --json
```

省略用例文件时，[Project.check()](api.md#projectcheck) 和命令行都用内置读图器检查各张电路的悬空输入、位宽冲突、多个驱动和缺失的子电路。可用 `--circuit` 或 `doc.check(circuit="main")` 只查指定定义。无需启动仿真或 Java。命令行拒绝外部库，遇到不支持的元件会报告 `INCOMPLETE`。草稿可在应用前调用 `draft.check()`。

检查 `report.ok`，再按 `report.diagnostics` 中的电路、元件编号、端口和位号定位。共享三态总线可能只产生警告，仍需用例验证使能条件。静态检查通过后，再用已知输入和预期输出验证功能。

`check`、`inspect`、`diff` 加 `--json` 后向标准输出写一个对象。退出码 0 对应 `ok: true`，包括成功列出工程或比较出差异。检查有错误、检查不完整或用例未全过时返回 1。参数、文件或运行错误返回 2 并附带 `error.code` 与 `error.message`。这两种失败都返回 `ok: false`。

## 用例检查

把下面的数据存为 `cases.json`，也可以直接粘到桌面的「仿真 → 电路测试 → 核对用例」。

```json
[
  {"inputs": {"A": 0, "B": 1}, "expected": {"Copy": 0, "Y": 1}},
  {"inputs": {"A": 1, "B": 0}, "expected": {"Copy": 1, "Y": 0}}
]
```

```sh
./vibelogisim check outputs.circ cases.json
./vibelogisim check outputs.circ cases.json --before previous.circ --json
./vibelogisim live check cases.json --file outputs.circ --before outputs.circ --json
```

第三条用已连接工作区中的版本和磁盘原件对照。此处 `--file` 只匹配窗口，`--before` 从磁盘打开。多个窗口匹配时可用 `live list --json` 找到标识，改用 `--window ID`。找不到工作区或访问被拒会报错。JSON 的 `origin` 区分 `file`、`desktop`、`draft` 和独立修改中的 `memory`，`dirty` 记录取样时的修改状态。核对 `document`、`revision`、`dependencies`、`engine`、`targets` 和 `completed` 可知道这次检查用了哪个版本、哪些端口和是否完整运行。

第二条用于手边有旧图时。分别检查两张图，报告修复、退步和无法比较的项目。用 `--circuit NAME` 单测一张子电路。输入输出向量各自从上电开始，也能改用[连续的时序检查](timing.md)。同一段输入要核对多套预期时，用 `actual = case.run(circuit)` 测一次，再逐个调用 `actual.check(other)`。需要检查同一步里被覆盖的值时，用 `case.run(circuit, actions=True)`。用 `case.with_reference(fn)` 从输入独立生成预期。见[步内动作与参考程序](timing.md#一个步骤里有多次赋值)。检查的退出码为 0（全部通过且可比）、1（未全过、缺少预期或不可比）、2（命令、文件或运行错误）。

## 标出一段接线

将[反相器示例](examples/inverter.circ)复制到工作目录，命名为 `example.circ`。下例在工作台关闭时也能运行。它标出通向 Y 的导线，重点指出反相器的输出端。

```python
from vibelogisim import Project

with Project.open("example.circ") as doc:
    c = doc.main
    out = c.one("NOT Gate").out
    info = c.picture("output.png", highlight=out.wires, mark=out)
    print(info["revision"], info["focus"]["items"])
```

`highlight` 和 `mark` 都接受一个元件、端口或线段，也可传入这些对象组成的列表或其他可迭代对象。只想指出一段线时直接传那条 `Wire`。空端也可以单独用 `mark` 指出。两项都省略时画整张电路。图是静态的，输出路径必须是新文件。查看某组输入下的读数请用[实测行配图](desktop.md#让报告里的图与读数相符)。

同一用法适用于草稿和桌面文档。对某次放置的子电路，沿 `inside` 进入后从该实例选取对象。`info["focus"]` 记录标出的对象、所在的定义、入口和实例路径。一次最多指定 128 个对象和 64 层实例。跨文档、草稿或实例时分别出图。应用草稿后在新修订上重新选取。

## 把同一份要求交给别人

在工作台「核对用例」中点「导出用例…」，或从 Python 创建同样的文件。每份文件只记录一张电路的名称和输入、预期。为跨工程比较，优先使用共同的输入、输出标签。

```python
from vibelogisim import CircuitTest, Vectors

test = CircuitTest("main", Vectors([
    {"inputs": {"A": 0, "B": 1}, "expected": {"Y": 1, "Copy": 0}},
    {"inputs": {"A": 1, "B": 0}, "expected": {"Y": 0, "Copy": 1}},
]))
test.save("outputs.json")
```

```sh
./vibelogisim check outputs.circ outputs.json
./vibelogisim run --example batch outputs.json first.circ second.circ
```

第二条逐份独立检查，同名文件用参数顺序区分。标准输出每行一个 JSON，分别报告通过、失败、未完成或文件错误。失败时的 `example` 可以单独存成 JSON 复现，完整回归请用原用例。示例不授予加载外部库的权限，不负责隔离不受信任的提交。

可以把同一份文件交给[开着工作台的人](desktop.md)。工作台会按名称找图，无需预先切换。检查的是该定义从初态接收指定输入的表现。实例所在的上下文和现场时钟都不随用例携带。

## 找到示例和编写自己的实验

执行 `vibelogisim guide` 列出手册与示例。用 `guide --json` 找到本机路径，`guide examples/repair` 显示源码，`guide events` 查看等待、应答和设备读回。把自己的实验保存为 `measure.py` 后，用 `vibelogisim run measure.py` 运行。脚本可以直接导入 `vibelogisim`。

| 想完成的事 | 从哪里开始 |
| --- | --- |
| 图还没接完，先修其中一路 | [在半成品上接线](partial.md) · [切开一个片段单测与提取](fragments.md) |
| 复用已有定义，只改其中一处 | [跨文件复用与嵌套实例](reuse.md) · [寄存器示例](examples/register_bank.py) |
| 做一张可以操控的图 | [放置按钮、鼠标与显示器](peripherals.md) |
| 等待接收，临时换掉存储器 | [应答程序](events.md) · [握手示例](examples/handshake.py) |
| 把失败交给别人复查 | [保留样本](evidence.md) · [重做并比较两版](continuity.md) · [交付工程](export.md) |
| 试改正在编辑的电路，验证后请人审阅 | [桌面连接和试改](desktop.md) |

## 从源码安装

开发预览，Python 3.10+，需要 Rust 工具链和系统 JDK 17+。在仓库根目录执行。安装脚本会新建独立环境，使用 uv 或 venv 和 pip，复制本机构建的后端、2.16 运行时和 Java 桥源码，最后实际接线、保存、重开并检查四组输入。虚拟环境仅供本地使用。首次启动原生观察或兼容仿真需要编译 Java 桥。

```sh
npm ci
npm run setup
cargo build --locked -p vibe-circuit-sdk
python3 sdk/python/install.py .venv-sdk
.venv-sdk/bin/python sdk/python/examples/repair.py outputs.circ
```

Windows 可用 `py -3` 和 `.venv-sdk\Scripts\python.exe`。示例的输出路径须为新文件，省略时自动使用临时目录。[完整示例](examples/repair.py) 先搭好一张带分叉的图并关闭，再重新接手。代码只给出要换的端口，保留旁路的责任由接线器承担。

开发时也可构建后在已有虚拟环境中执行 `python -m pip install -e sdk/python`。源码模式优先使用本树 `target/debug/vibe-sdk`，其次是 release。自定义构建路径可设 `VIBE_SDK_BIN` 为可信程序的绝对路径。从源码执行可编辑安装时需要自行构建后端。工作台连接另需装有相应功能的桌面程序。

## 写一个定义，放两次

`draft.add_circuit` 创建文件里的子电路定义。函数可以返回它，同一份草稿的其他电路可以直接放置它。给出元件位置后，按端口接线，保存的文件里有真实的元件和导线。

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

- `input(name, at, width=1)` 和 `output(name, at, width=1)` 返回该引脚在定义内部的端口。位宽用 1–32 的整数。放置时可同时指定朝向和标签位置，例如 `c.input("A", (80, 160), facing="north", labelloc="south")`。两项均支持 north、south、east、west，批量绘制也适用。输入脚默认关闭三态，可以直接用作 `simulate(drives=...)` 的输入。实例上的同名端口方向与内部相反。
- `connect(source, target, tap=None, via=(), tap_x=None, tap_y=None, x=None, y=None, first=None)` 从确定的输出接到空闲输入，可以从已有线束分叉。拐点按源到目标排列。目标已由指定来源唯一驱动且位序一致时，保留原接线和修订。已有其他接线或线头、多驱动、涉及位宽冲突或无法保持其他端口逐位关系时拒绝。[图上别处的位宽错误](partial.md)可以保留。若要有意换掉一条接线，用 `replace_input(target, source)`。两者都不会移动元件。
- `unit.inside` 用于沿实例路径观察运行状态。`unit.definition` 取得这一类实例共享的定义。修改其中的寄存器会影响全部使用处。改变已使用子电路的引脚时，SDK 核对原生端口位置、对应引脚、方向、宽度和索引。会改变对应关系时抛出 `INTERFACE`，草稿保持原样。
- `unit = unit.specialize("Separate")` 复制本文件里的定义，仅把父定义中选定的元件改为使用副本，并返回新元件。再通过 `unit.definition` 编辑。嵌套子电路仍共享。父定义被放置多次时，每一处都会看到此修改。若要改动某条嵌套路径，先从外层逐级分开。重叠歧义、悬空引用或定义直接包含专用外设绑定时会拒绝复制。

[寄存器示例](examples/register_bank.py) 从零搭 32 路共时钟的四位寄存器，重开后把第 17 路改为下降沿采样，先在草稿对照原件，再保存和重开验证。在空闲路径执行以下命令。

```sh
.venv-sdk/bin/python sdk/python/examples/register_bank.py bank.circ
```

## 修改、验证、保存

下面的例子适用于 A 同时驱动 Copy 和 Y，打算让 Y 独立跟随 B 的电路。工程关闭时不会自动应用或保存。含外部库的文件可能执行第三方 Java 代码，只有核实过文件及依赖来源才传 `trust_libraries=True`。

```python
from itertools import product
from vibelogisim import Project

with Project.open("inputs.circ") as project, project.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    if not c.same_net(y, c.pin("A").out):
        raise ValueError("原接法与预期不同")
    c.replace_input(y, c.pin("B").out)
    with draft.simulate() as sim:
        for a, b in product((0, 1), repeat=2):
            frame = sim.set(A=a, B=b)
            if (frame.read("Copy"), frame.read("Y")) != (a, b):
                raise ValueError(frame)
    project.apply(draft, title="让 Y 跟随 B")
    project.save()
```

- `project.circuits` 列出定义，`project.circuit(name)` 取一个。通过 `c.components`、`c.wires` 和 `c.width_errors` 看原图。`c.find("Pin", label="A")` 返回全部匹配，可以按 `at=(x, y)`、按键 `key` 和原始属性过滤。`one` 必须恰好找到一个，否则明确失败。
- 文件工程按需读取接线信息。查看 `component.bounds` 或自动布线时才需要完整外形。
- 通过 `component.ports` 看索引、位宽、方向、语义名和位置。`part[0]` 取第一个端口，`part["D"]` 按角色或实际端口提示精确匹配。`part.out` 要求唯一输出。`port[0].contacts` 列出最低位的所有接点，包含本身和分线器等无源接点。`same_net` 检查整个总线的位序。`c.adjacent(rom.address, kind="Splitter", end="trunk").one().branch(0)` 从 ROM 地址端沿同一总线找到分线器的第一支。网络编号只在本页本次观察中有意义。
- `ram["clock"]` 取得时钟脚。`c.adjacent(clk, kind="RAM", end="clock")` 可查时钟线是否确实接到这个角色。分离总线 RAM 的端口依次是 `dataOut`、`address`、`chipSelect`、`load`、`clear`、`clock`、`store`、`dataIn`。共用总线的 RAM 用双向 `data` 取代 `dataOut`，没有 `store` 和 `dataIn`，异步型也没有 `clock`。ROM 有前三个端口。只给已核对的原生实现标注这些角色。
- `replace_input(target, source, tap=None, via=(), tap_x=None, tap_y=None, x=None, y=None, first=None)` 与 `connect` 共用走线选项。在 `with c.route() as r` 内可混合 `r.replace_input(...)` 和 `r.connect(...)`，整批一起生效或放弃。仅改本定义的接收支线，拐点按源到目标排列。沿旧线走到第一个分叉，尝试连接，核对所有端口位的连接关系。遇到共享接点、位宽不明、驱动不唯一、双向端口或无法安全走线时可能拒绝。不会为腾出位置移动元件。修改定义会影响所有实例。
- `moved = part.move((20, 0))` 按偏移移动元件并取回新位置的元件。用 `c.move([part, wire], (20, 0))` 一次平移多项，移动后重新取得对象。默认保留连接，冲突或无法验证时整次失败。明确希望留下原线时可以传 `detach=True`。
- `cell.set_symbol({"D": (100, 140), "Q": (220, 140)}, anchor=(100, 140), shapes=[dict(tag="rect", x=100, y=100, width=120, height=80)])` 修改封装后会重接每处父图实例，校验接线和元件重叠。改完用 `instance["Q"]` 重新取端口。给已有实例的定义增加引脚时，新端口须保持空闲。移除、改位宽或方向会影响已有实例时拒绝修改。封装编辑和实例重接需要兼容运行时。
- `c.place("Pin", (80, 80), library="#Wiring", label="A")`、`c.connect((80, 80), (180, 80))`、`part.update(label="A1")`、`c.remove(*objects)` 是显式图面编辑，属性值使用文件中的字符串。主动写入的属性按元件当前配置检查，读回规范值。未知属性会使该次操作失败，包括整批 draw。读取已有文件仍保留未知字段。按点画线允许中间未接完的状态，调用者负责验证最终结果。
- 同一草稿中，继续放置和接线时可保留元件、端口和位引用，连接信息随当前草稿更新。重新配置元件后从该元件重新取端口。子电路引脚改变后重新取实例端口。删除再在原坐标放回、重叠导致身份不明、分离定义都会使相关旧引用失效。导线只在当次修订有效。应用、撤销、重做或重新打开后从当前工程取对象，跨草稿不能混用引用。
- 草稿只有显式 `apply` 才进入项目内存，整份草稿可一次 `undo()` 和 `redo()`。另一份草稿已应用，即使随后撤销回相同字节也会使原草稿过期。文件或外部库变化后请重新打开核对。`save()` 才写盘，已有工程也可 `save("同目录新文件.circ")`，新文件成为当前路径。此操作不打包素材，不覆盖同名的其他文件。
- `SDKError.code` 区分 `NOT_FOUND`、`AMBIGUOUS`、`STALE_REVISION`、`EXTERNAL_CHANGE`、`LIBRARIES`、`REWIRE`、`UNKNOWN` 等错误。建议用上下文管理器释放工程和仿真。由启动该实验的线程依次推进时钟，可把不可变样本传给其他线程。

在一个 Python 程序里批量检查文件时，逐份使用 `with Project.open(path) as project:` 即可。退出作用域就结束该工程的草稿和仿真。SDK 最多保留一个空闲后端，下一份文件仍从磁盘重新加载。并行打开的工程、桌面连接和显式信任外部库的工程各用独立后端。退出 Python 时释放空闲进程。

## 驱动并观察

每次 `simulate()` 独立启动，固定入口、实例路径和修订。文件草稿编辑保留旧实验。工作台设计发生变化时，要重新取得桌面快照并启动新实验。默认按引脚标签和按钮键位或标题绑定，重名时显式传入映射。用 `project.circuit("unit").simulate()` 单测该定义。若要看它装在父图里时的实际状态，沿具体实例的 `inside` 找观察点。下例假定父图有一个名为 unit 的子电路实例，内部有标为 Ready 的输出脚及一个时钟。

```python
from vibelogisim import Project, WaitTimeout

with Project.open("processor.circ") as p:
    top = p.main
    child = top.one("unit").inside
    probes = {"ack": child.pin("Ready"), "clk": child.one("Clock")[0]}
    with p.simulate(drives={"req": top.pin("Request")}, observe=probes) as s:
        s.set(req=1)
        try:
            hit = s.until("ack", 1, limit=1000)
            print(s.engine, hit.ticks, hit.bits("ack"))
            edge = s.next_edge("clk", limit=100)
            print(edge.before.signals, edge.after.signals)
        except WaitTimeout:
            print(s.sample)
```

| 操作 | 语义 |
| --- | --- |
| `s.set(A=1, B=0)` | 校验全部输入，再一起传播。两次调用之间有一次独立稳定过程。可用 `s.set({"名称": 1})`。可驱动根电路输入引脚和选定实例里的按钮。 |
| `s.tick(n)` | 所有内置时钟共同推进 n 个物理 tick。无内置时钟时改用 `set` 驱动实际输入。 |
| `s.sample`、`s.bits(name)`、`s.read(name)` | 读最近稳定样本，不推进。二进制字符串保留未知和错误位，含这些位时整数读取报错。 |
| `s.memory(ram, offset, count)` | 按字读这个实例的 RAM 或 ROM，每次最多 128 个字。[实例示例](examples/ram.py) |
| `s.received(display)` | 读显示器上次接收，输入信号变化可能还没触发刷新。[条件刷新](examples/peripherals.py) |
| `s.until(name, value, limit=n)` | 先检查当前稳定点，再逐 tick 检查到上限，含最后一拍。 |
| `s.until_change(name, limit=n)` | 从下一拍开始看整条信号的变化，包含未知位变化。 |
| `s.next_edge("a", "b", edge="rising", limit=n)` | 按相邻稳定点的 0→1 或 1→0 比较，返回前后样本与同拍命中的所有名称。下降沿用 `falling`。 |
| `s.reset()` | 将本次实验重启到上电初态 T0。测试电路本身的复位输入用 `set`。 |

等待超时抛出 `WaitTimeout`，停留在最后一拍，可以继续。样本是不可变的。这里的边沿限稳定点之间的变化，无法捕获一次传播内的窄脉冲，也不证明某个内部寄存器实际采到了前一稳定点的值。输入和等待数值使用无符号整数，至多 32 位。

`engine="auto"` 在启动时检查这次要运行的电路及其引用的子电路。支持的 2.7.1、2.15 和 2.16 电路优先使用 Rust。未引用的草稿页可以留在工程里。如果某个元件或采样时序需要原版，例如逻辑门产生的时钟，完整版会尝试匹配版本的 Java 兼容引擎。桌面安装包只附带 Logisim-ITA 2.16。若 2.15 工程需要原版引擎，请在启动 SDK 前将环境变量 `VIBE_LOGISIM_LEGACY_JAR` 设为可信的 2.15 运行文件的完整路径。可显式要求 `"rust"` 或 `"compatibility"`。同一次独立实验不会中途切换引擎。通过 `s.engine` 和 `s.revision` 核对实际运行对象。

完整版使用原生 Java 读取端口和接线。独立版可以直接分析并运行受支持的逻辑门、寄存器、存储器、算术件、普通子电路和外设，支持识别 2.7.1、2.15 与 2.16 的基本电路。检查和比较能读取更多受支持的元件，例如自定义外观的子电路、分线器和多路选择器。无法确认所有端口或位宽时，整图比较会报告原因。查询完整属性、编辑接线或使用外部库可能仍需原版运行时。

`part.origin` 区分 `builtIn`（内建）、`local`（本地定义）、`library`（外部库）与 `unknown`。按名字查找时先核实来源。`circuit.pin("A")` 和默认仿真输入只认内建元件。

## 回归

```sh
cargo test -p vibe-circuit-sdk -p vibe-circuit-services -- --include-ignored
.venv-sdk/bin/python -m unittest discover -s sdk/python/tests -v
```

接入工作台后，`doc.sample(ids)` 一次读取同一现场帧的元件。省略 ID 时读取当前实例，最多 2048 个元件。没有匹配的帧时 `available` 为假。`doc.signals()` 支持分页，跨页读取期间时钟仍可推进。显示器的 `display` 按端口顺序保留接收的二进制值，`ports` 是当前输入。另见[定义改名、主图与链接电路库](reuse.md)。
