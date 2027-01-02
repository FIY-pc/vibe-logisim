# AI 助手电路操作速查

[English](../agent.md)

用 `vibelogisim guide agent --lang zh` 离线读本页，用 `vibelogisim guide Circuit.connect` 查签名，用 `vibelogisim guide examples/repair` 看修复脚本。

- **新建**　先定引脚名、位宽、时钟沿和预期输出。在 Python 3.10+ 环境中运行 `python -m pip install vibelogisim`。
- **已有文件**　先运行 `vibelogisim inspect design.circ --json`，核对主电路、引脚和库。加载第三方 JAR 可能执行代码，授权信任前先审查。
- **窗口中尚未保存的修改**　启用桌面访问后，用 `vibelogisim live list --json` 找到并[连接目标窗口](desktop.md)。由工作台保存。若连接失败，先停下来，以免误改磁盘上的旧版本。

## 在 10 单位网格上接线

- **第一条线**　`c.connect(src, dst)` 的两端都用端口。可以自动布线，也可用 `x=120` 指定转折列或 `y=80` 指定转折行。若全用坐标，调用 `c.wire(start, bend, end)`。
- **从已有导线分支**　`tap_x=110` 应只命中一段已有横线。竖线用 `tap_y`。避开拐角。命中多处时用 `tap=(110, 80)` 指明分支点。
- **指定拐点**　使用关键字参数 `via=[(110, 160), (210, 160)]`，可以搭配 `tap`。省略 `x`、`y`、`first`、`tap_x` 和 `tap_y`。碰到其他元件或导线时，移动拐点或改用自动布线。

## 搭一个半加器，测遍所有输入

在空目录中将下段保存为 `build.py`，运行 `python build.py`，得到 `half.circ`。预期值用整数加法独立算出。四组输入先测草稿，存盘重开后再测一次。

```python
from vibelogisim import Project

def verify(doc, monitor=False):
    if not (report := doc.check()).ok:
        raise ValueError(report.diagnostics)
    with doc.simulate(engine="rust") as sim:
        for a, b in [(0, 0), (0, 1), (1, 0), (1, 1)]:
            frame = sim.set(A=a, B=b)
            got = frame.read("Sum"), frame.read("Carry")
            expected = (a + b) % 2, (a + b) // 2
            if monitor:
                got += (frame.read("Copy"),)
                expected += (expected[1],)
            if got != expected:
                raise ValueError((a, b, got, expected))

with Project.new() as p, p.edit() as d:
    c = d.main
    a = c.input("A", (60, 80))
    b = c.input("B", (60, 220))
    xor = c.place("XOR Gate", (260, 100), library="#Gates", inputs="2")
    carry = c.place("AND Gate", (260, 200), library="#Gates", inputs="2")
    c.connect(a, xor.inputs[0])
    c.connect(b, carry.inputs[1])
    c.connect(a, carry.inputs[0], tap_x=110)
    c.connect(b, xor.inputs[1], tap_x=160)
    c.connect(xor.out, c.output("Sum", (400, 100)))
    c.connect(carry.out, c.output("Carry", (400, 200)))
    verify(d)
    p.apply(d)
    p.save("half.circ")
with Project.open("half.circ") as p:
    verify(p)
```

## 增加一条支路，保住原来的接线

若想一次生成两份文件，在新目录里把下段追加到 `build.py` **末尾再运行**。对每组输入，新增输出都应跟随 Carry。

```python
with Project.open("half.circ") as p, p.edit() as d:
    c = d.main
    before = c.snapshot(other_definitions=True)
    copy = c.output("Copy", (400, 300))
    c.connect(c.signal("Carry"), copy, tap_x=320)
    before.assert_preserved(c)
    verify(d, monitor=True)
    p.apply(d)
    p.save("monitor.circ")
with Project.open("monitor.circ") as p:
    verify(p, monitor=True)
```

```sh
vibelogisim inspect half.circ --circuit main --json
vibelogisim check monitor.circ --json
vibelogisim diff half.circ monitor.circ --json
```

先读 JSON 再决定改哪里。上面三条命令返回 0 表示成功，1 表示检查未通过或未完成，2 表示参数、文件或执行错误。

- 检查 `diagnostics` 里的接线问题。验证功能时，用[用例文件](projects.md)或独立计算的预期值。即使 `diff` 成功，也要核对改动。
- [改接](changes.md) Copy 前重新取快照。用 `y = c.pin("Copy")[0]`、`c.replace_input(y, c.signal("Sum"))` 和 `before.assert_preserved(c, rewire=y)`。改完重新验证。
- `p.apply(d)` 将修改应用到打开的工程。关闭未应用的草稿会丢弃改动。用 `p.save("new.circ")` 在同目录另存，直接调用 `p.save()` 会写回当前文件。

## 找准端口和实例

`c.place` 省略 `library` 时查找本地子电路。放置内置元件时保留库名开头的 `#`，属性值用字符串。用 `part.ports`、`port.location`、`port.width` 核对几何和位宽。修改后重新取端口。

| 库与元件 | 属性 | 返回元件上的端口 |
| --- | --- | --- |
| `#Gates` AND Gate、XOR Gate | `inputs="2"` | `.inputs[0]`、`.inputs[1]`、`.out` |
| `#Wiring` Constant、Splitter | `width="4", value="0xa"` 或 `incoming="2", fanout="2"` | 常量 `.out`，分线器 `["trunk"]`、`.branch(0)` |
| `#Arithmetic` Adder | `width="4"` | `[0]` 和 `[1]` 是加数，`[2]` 和，`[3]` 进位输入，`[4]` 进位输出 |
| `#Memory` Register | `width="8", trigger="rising"` | `["d"]`、`["q"]`、`["clock"]`、`["enable"]`、`["clear"]`、`["chipSelect"]`、`["preset"]` |
| `#Memory` RAM | `addrWidth="4", dataWidth="8", bus="separate"` | `["address"]`、`["dataIn"]`、`["dataOut"]`、`["store"]`、`["load"]`、`["chipSelect"]`、`["clear"]`、`["clock"]` |
| `#Plexers` Multiplexer | `select="1", width="4", enable="false"` | `[0]` 和 `[1]` 数据，`[2]` 选择，`[3]` 输出 |

- [复用电路](reuse.md)　给 `unit = d.add_circuit("Unit")` 添加引脚后，用 `part = c.place(unit, (600, 200))` 放实例。按名称取端口，如 `part["D"]`。修改定义会影响每个实例。
- [显存屏](peripherals.md)　用 `screen = c.peripherals.pixel_screen((600, 80))` 或 `c.peripherals.text_screen((600, 80))` 放置。通过 `screen.signals["Addr"]` 取地址端，其余键为 `Data`、`WE`、`Clk`、`Clr`。用 `sim.vram(screen)[y * width + x]` 读单元。

## 检查布局和稳态画面

内置 PNG/SVG 绘图无需 Java，目标文件已存在时会拒绝覆盖。第一条命令画电路定义。加 `--set` 或 `--ticks` 会运行仿真。在带时钟的电路上，`--ticks 4` 推进四个 tick。

```sh
vibelogisim render half.circ -o overview.svg --circuit main --scale 2
vibelogisim render half.circ -o both.png --set A=1 --set B=1
```

```python
from vibelogisim import Project
with Project.open("half.circ") as p:
    p.render("plan.svg", circuit="main", scale=2)
    with p.simulate(engine="rust") as sim:
        sim.set(A=1, B=1)
        sim.render("state.png", scale=2)
        assert (sim.ticks, sim.read("Sum"), sim.read("Carry")) == (0, 0, 1)
```

- 用 `d.render("draft.svg")` 预览尚未应用的草稿。也可以直接调用电路的 `c.render("sheet.png")`。工程和草稿均可用 `circuit="Unit"` 指定电路定义。
- 带状态渲染需用 `engine="rust"`。用 `sim.render("inside.svg", circuit=part.inside)` 画指定实例。渲染读取当前状态，不推进时钟。核对标签遮挡、容易误读的交叉和位序。
- 另一个绘图方法 `picture()`、第三方 Java 元件及原版兼容仿真都需要 JDK 与匹配的 Logisim JAR，详见[运行环境](projects.md)。

## 验证时序并交付

- **时序**　先设好数据。若时钟是名为 Clk 的输入引脚，用 `sim.set(Clk=0)` 再 `sim.set(Clk=1)` 给出上升沿。若用[内置时钟](sequence.md)，`sim.tick(1)` 只推进一个 tick，可能不足一个周期。
- 读到未知位或错误位时用 `sim.bits("Q")`。推进仿真前，按具体实例检查[存储器](events.md)和[显示内容](peripherals.md)。
- 交付时说明保存位置、输入、期望值、实测值和未验证的情况。若有素材或库，用 `p.export("project.zip")` 打包，并[解压核对入口](export.md)。
