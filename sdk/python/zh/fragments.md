# 单独运行电路的一部分

[English](../fragments.md)

两个反相器都接到 `D`，整图上只能同时收到相同的值。先把两个门临时取出，分别送入 1 和 0，再回到原图检查 `D=1`。下例从空工程开始，不写文件。

```python
from vibelogisim import Project

with Project.new() as project, project.edit() as draft:
    c = draft.main
    source = c.input("D", (60, 120))
    a = c.place("NOT Gate", (190, 80), library="#Gates", size="20")
    b = c.place("NOT Gate", (190, 160), library="#Gates", size="20")
    c.connect(source, a.inputs[0])
    c.connect(source, b.inputs[0])

    probes = {"Y": a.out, "Z": b.out}
    part = c.fragment(a, b)
    assert len(part.inputs) == 2
    first, second = a.inputs[0], b.inputs[0]
    assert part.net(first[0]) is not part.net(second[0])
    assert part.net(first[0]).original == part.net(second[0]).original
    with part.simulate(drives={"A": first, "B": second}, observe=probes) as trial:
        test = trial.set(A=1, B=0)
        assert (test.read("Y"), test.read("Z")) == (0, 1)
    with c.simulate(observe=probes) as whole:
        test = whole.set(D=1)
        assert (test.read("Y"), test.read("Z")) == (0, 0)
```

片段输出 `(0, 1)`，整图输出 `(0, 0)`，都符合各自的接法。两个输入在片段里已经分开，原图上仍属同一个网。

## 选择保留的导线

文件工程、草稿和[桌面快照](desktop.md)都可以用 `c.fragment(*components)`。默认只保留能确认完全属于所选元件的内部连线。来自外部的分支留在片段外。

若要让几个输入仍连在一起，用 `wires=` 指定**全部**要保留的导线。`wires=()` 不带走任何线。端口直接接触、分线器或两只选中的同名隧道仍可能让端口相通。

| 查看 | 含义 |
| --- | --- |
| `part.wires` | 保留的原图导线。 |
| `part.through` | 至少两处接回外部、片段内没有端口的过路线，不增加实验输入。 |
| `part.net(port[i])` | 切开后的局部连接。`inside` 列出片段内端口位，`outside` 是原网未选中的端口位，`landings` 是接回原图的坐标。跨界隧道保留本侧接点。 |
| `part.connections` | 全部局部位连接。非空的 `original` 相同，表示原本同网。`Bit` 仍指向原图，`port[i].contacts` 可找回整网端口。 |
| `part.inputs`、`part.outputs` | 只列出方向为 `input` 和 `output` 的位。其他类型看 `connections`。 |

`drivers` 和 `outside_drivers` 分别列出两侧可能的驱动。两侧都有驱动时方向为 `shared`，双向器件可能为 `inout`。只有分线器和隧道时为 `passive`。片段内已有驱动和接收、无外部接点的位为 `internal`。无法确认的位为 `unresolved`。

## 运行片段

`part.simulate(drives=..., observe=...)` 将名字绑定到所选端口。和[整图仿真](projects.md#驱动并观察)一样，可选择 `engine`，再用 `set`、`tick`、`read` 和 `bits`。

每个测试输入驱动一个完整端口。重复驱动同一位、反向驱动已有输出或无法核对接线时，实验在启动前失败。保留原输入引脚或按钮时，可直接驱动其输出端口。临时测试引脚只存在于副本中。

实验从上电开始。进入实例选取时只分析该层定义，不带入父图信号或状态。受控缓冲器释放总线后，片段可能读到 `xx`，整图却能读到另一端送来的值。两组样本分属不同电路，复验时不可互换。选取和运行都不改原图。原图变化后重新选取。

## 检查桌面未保存的版本

[桌面连接](desktop.md) `desk` 已获准后，从快照中选取。假设主图恰好有两个反相器，输入都接到 `D`。

```python
with desk.snapshot() as doc:
    c = doc.main
    a, b = c.find("NOT Gate")
    assert c.same_net(a.inputs[0], b.inputs[0])
    assert a.inputs[0].source.component.label == "D"
    part = c.fragment(a, b)
    with part.simulate(drives={"A": a.inputs[0], "B": b.inputs[0]},
                       observe={"Y": a.out, "Z": b.out}) as run:
        v = run.set(A=1, B=0)
        assert (v.read("Y"), v.read("Z")) == (0, 1)
```

桌面从授权修订生成临时副本。测试引脚的位置和位宽取自选中端口。若该点已有引脚，可以保留并驱动原输入引脚，或只选内部接收端。测试不会推进窗口时钟或把测试引脚写进工程。

这条连接上整图与片段合计可同时运行两个实验。每次最多选择 4,096 个元件和导线，输入和观察各最多 128 个。选其他片段不会中断已有实验。原图变化或连接失效后，取得新快照再选。

## 提取为子电路

在同一份可编辑草稿里调用 `part.extract`。下面先试四位分线器，将偶数位和奇数位分到两路。主图保留原分线器，在 `Pair` 上放两份提取结果。

```python
from vibelogisim import Project

with Project.new() as p, p.edit() as draft:
    c = draft.main
    s = c.place("Splitter", (160, 120), library="#Wiring", appear="center",
                facing="east", incoming="4", fanout="2",
                bit0="0", bit1="1", bit2="0", bit3="1")
    part = c.fragment(s)
    bus, even, odd = s["trunk"], s.branch(0), s.branch(1)
    with part.simulate(drives={"D": bus}, observe={"E": even, "O": odd}) as trial:
        v = trial.set(D=0b0110)
        assert (v.read("E"), v.read("O")) == (2, 1)

    cell = part.extract("Halves", inputs={"D": (bus, (60, 120))},
                        outputs={"E": (even, (280, even.location[1])),
                                 "O": (odd, (280, odd.location[1]))})
    board = draft.add_circuit("Pair")
    probes = {}
    for name, row in (("L", 100), ("R", 200)):
        chip = board.place(cell, (200, row))
        x, y = chip["D"].location
        board.connect(board.input(name, (x - 80, y), width=4), chip["D"])
        probes[name] = chip["E"]
    with board.simulate(observe=probes) as run:
        v = run.set(L=0b0001, R=0b0100)
        assert (v.read("L"), v.read("R")) == (1, 2)
    p.apply(draft)
```

### 定义引脚

每个唯一名称对应 `(端口, *拐点, 引脚位置)`。例如 `"EN": (enable, (300, 230), (110, 230))` 加一个拐点。从端口出发，各段须水平或竖直。引脚沿用整个端口的位宽和顺序。需要换序时选入分线器。

原有引脚随选择复制。已有完整接口且至少一个输出时，直接用 `part.extract("Cell")`。新定义复制元件、原始属性、ROM 内容和所选导线，引用的子电路仍共享。默认使用普通外观。若要自定义封装，先配好 Java 环境，在放置实例前调用 [`cell.set_symbol(...)`](../api.md#circuitset_symbol)。

### 在原位换成实例

默认不改原图。若要原位替换，用 `replace_at=(x, y)` 指定实例锚点。须选入全部内部线，不带多余导线或原图引脚，并给每条跨界连接提供接口。实例引脚要与对应端口逐一重合。SDK 核对父图的连接和驱动，不会挪动父图导线。

提取逐位核对连接。共享驱动、双向、未决或缺少驱动的位、内部接法改变、外设绑定等都可能导致拒绝。失败时保留此前的草稿修改。成功后从更新的草稿重新选取。

新定义和可选的原位替换属于同一笔修改。`p.apply(draft)` 后用 `p.undo()` 撤销整次应用，写盘另用 `p.save(...)`。提取需要可编辑的文件草稿。桌面只读快照可独立实验。提取不迁移运行状态，仍需换输入验证行为。
