# AI 助手电路操作速查

[English](../agent.md)

运行 `vibelogisim guide agent --lang zh` 可离线查看本页。用 `vibelogisim guide Circuit.connect` 查方法签名，用 `vibelogisim guide examples/repair` 看完整修复脚本。

## 先确定改哪一份

- **新建电路**　确认引脚名、位宽、时钟沿和预期输出。在 Python 3.10+ 环境中运行 `python -m pip install vibelogisim`。
- **已有文件**　先运行 `vibelogisim inspect design.circ --json`，核对主电路、引脚和库。加载第三方 JAR 可能执行代码，授权信任前先审查。
- **窗口里尚未保存的修改**　启用桌面访问后，用 `vibelogisim live list --json` 找到并[连接目标窗口](desktop.md)。保存由工作台控制。若连接失败，先停下来，以免误改磁盘上的旧版本。

用 `vibelogisim guide --json` 定位随包指南和示例。运行 `vibelogisim guide agent` 可查看英文版。

## 搭一个半加器，测遍所有输入

在空目录中将下段保存为 `build.py`，运行 `python build.py`，得到 `half.circ`。预期值用整数加法独立算出。四组输入先测草稿，存盘重开后再测一次。

```python
from itertools import product
from vibelogisim import Project

def verify(doc, monitor=False):
    report = doc.check()
    if not report.ok:
        raise ValueError(report.diagnostics)
    with doc.simulate(engine="rust") as sim:
        for a, b in product((0, 1), repeat=2):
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

这三条命令的退出码 0 表示执行成功，1 表示检查不通过或未完成，2 表示参数、文件或执行错误。先读 JSON 再决定改哪里。

- `check` 静态检查接线，出错时看 `diagnostics` 里的电路和端口。验证功能可加[用例文件](projects.md)，也可像上例一样独立计算预期输出。
- `diff` 成功时仍可能有差异。这里应只新增输出及相关接线。
- 若要[改接一路](changes.md)，为 `monitor.circ` 新建草稿并重新取快照。让 Copy 跟随 Sum 时，执行 `y = c.pin("Copy")[0]`、`c.replace_input(y, c.signal("Sum"))` 和 `before.assert_preserved(c, rewire=y)`。应用前验证新的行为。
- `p.apply(d)` 将修改应用到打开的工程。关闭未应用的草稿会丢弃改动。用 `p.save("new.circ")` 在同目录另存，直接调用 `p.save()` 会写回当前文件。

## 找准端口和实例

| 目标 | 用法 |
| --- | --- |
| 摆元件、连线 | 坐标按 10 对齐，标签旁留空。引脚辅助方法返回端口，`c.place` 返回元件，属性值用字符串。 |
| 查几何与属性 | 看 `part.ports`、`part.bounds` 和 `part.properties()`。改位宽或朝向后重新取端口。 |
| 追踪总线 | 先看 `c.pin("Data")[0].drivers`。已有端口引出位 2（从 0 起）时可用 `c.signal("Data", bit=2)`，否则先加分线器。 |
| 复用电路 | 用 `unit = d.add_circuit("Unit")` 建定义，放好引脚，再用 `part = c.place(unit, (600, 200))` 放实例。修改定义会影响每个实例。 |
| 只看一路 | 从仿真顶层沿 `part.inside` 进入具体实例。若只改其中一份，参见[实例独立修改](reuse.md)。 |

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

- 每次新仿真都从上电状态开始。要让[示例寄存器](sequence.md)采到 9，先 `sim.set(D=9, Enable=1, Reset=0)`，再 `sim.tick(1)`。一个 tick 可能不足一个时钟周期。`Sequence.from_rows` 从第二行起先走时钟，再应用该行输入。
- 读到未知位或错误位时用 `sim.bits("Q")`。推进仿真前，按具体实例检查[存储器](events.md)和[显示内容](peripherals.md)。
- 交付时说明保存位置、输入、期望值、实测值和未验证的情况。若有素材或库，用 `p.export("project.zip")` 打包，并[解压核对入口](export.md)。
