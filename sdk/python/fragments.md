# 将电路的一部分单独运行

两个反相器都接到 D，在原电路上只能同时收到 0 或同时收到 1。把两个门临时取出来，就能单独送入 1 和 0，再回原接线核对。以下程序从空工程开始，退出时没有保存文件。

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

## 选哪些线

在文件工程、草稿或[桌面快照](desktop.md)里，`c.fragment(*components)` 随元件保留能确认完全属于这些元件的内部连线。同一原信号由外部分叉供给多个输入时，默认把这些分支留在片段外。要让几个输入在实验中继续连着，给 `wires=` 传入本次要保留的全部导线。传 `wires=()` 不带走任何导线。端口直接相接、分线器内部连通或两只选中的同名隧道仍可能让几只脚相通。

- `part.wires` 是保留的原图导线。`part.through` 列出其中只从片段经过、两处以上接回外部、片段内没有端口的导线。它们不增加实验输入。
- `part.net(port[i])` 返回切开后的局部连接，`inside` 是仍相通的端口位，`outside` 是原网中未选中的端口位，`landings` 给出接回原图的接点坐标。跨界隧道保留本侧隧道的接点。
- `part.connections` 按位列出局部连接。两条连接的 `original` 相同且有值，说明它们原本在同一张位网上。`Bit` 一直指向原图，`port[i].contacts` 可以找回包括其他局部连接在内的整网端口。
- `drivers` 和 `outside_drivers` 分别给出内部和未选元件上的可能驱动端。两边都有驱动时 `direction` 为 `shared`，有双向器件时可能为 `inout`。分线器和隧道没有主动驱动能力，只有这类端口的位记为 `passive`。无法确定接线的位记为 `unresolved`。
- `part.inputs` 和 `part.outputs` 分别收集 `input` 和 `output` 类型的位。片段内部已有驱动和接收、没有外部接点的位为 `internal`。用 `connections` 检查全部类型，尤其是共享总线。

## 怎样试

`part.simulate(drives=..., observe=...)` 显式绑定端口，支持和整图实验一样的 `set`、`tick`、`read`、`bits` 和 `engine`。每个测试输入驱动一个完整端口，先核对所有位都能独立驱动。重复驱动同一位、尝试反向驱动片段已有输出或接线无法核对时，实验会在运行前失败。若保留原输入引脚或按钮，可直接用其输出端口驱动。实验输入只存在于临时副本。

实验从上电状态开始。实例内选取也只分析该层定义，不带入父电路的驱动或运行状态。受控缓冲器释放总线时，单独运行可能读到 `xx`，在整图中却能读到另一端送来的值。独立实验与整图的样本分属不同电路，不能用一个替另一个做复验。

固定片段后若修改了原图，应再次选取。创建片段和运行实验不会修改原图。

## 在桌面正在编辑的图上检查

工作台已批准连接 `desk` 后，即使还没保存，也可以在同一份修订上分开测两个反相器。假设主电路有两个反相器，输入都接到引脚 D。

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

桌面从授权修订里的元件和导线生成临时副本。测试引脚的坐标和位宽取自所选端口。若该点已经有引脚，保留原输入引脚并驱动它，或只选内部接收端。片段不会推进窗口里的时钟，也不会把测试引脚写进工程。

同一桌面连接上，整图与片段合计可同时运行两个实验。每次选取最多包含 4096 个元件和导线，输入与观察各最多 128 个。选择其他片段不会中断已经启动的实验。原图变化或连接失效后，请从新快照重新选取。

## 把验证过的片段提成子电路

在同一份草稿里，用 `part.extract()` 指定新定义的接口。下面先试分线器，再把偶数位和奇数位拆开。主图保留原来的分线器，另建一张图放两份提取结果。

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

- 每个新引脚写成 `"名称": (原端口, 引脚坐标)`。可在两者间插入拐点，例如 `"EN": (enable, (300, 230), (110, 230))`。从端口出发，各段应水平或竖直。引脚沿用整个端口的位宽和顺序，需要换序时把分线器选入片段。
- 原有引脚随选择复制，已经选入完整输入输出接口时可直接 `part.extract("Cell")`。引脚名称须唯一，至少有一个输出。内部元件、原始属性、ROM 数据和选中的线会复制到新定义，已有子电路继续共用。新定义使用默认外观，可在放置实例前调用 `cell.set_symbol()`。
- 接口和连接按位核对。共享驱动、双向或不确定的位、缺少驱动、新连线改变内部连接、外设绑定等情况会拒绝提取。发生错误时，原草稿及此前的修改保留。提取成功后从更新的草稿重新选择片段。
- 默认原图不动。如果明确希望在原位使用一份新实例，可额外给出 `replace_at=(x, y)` 作为实例锚点。仅当选入全部内部线、没有额外导线或原图引脚、所有跨界连接都有对应接口、实例各脚与指定端口位置逐个重合、父图连接和驱动可核对时才执行。不会挪动父图上的线来适应默认外观。
- 新定义和可选的原位替换属于同一笔草稿修改。调用 `p.apply(draft)` 后可用 `p.undo()` 撤销整笔应用。保存仍需 `p.save(...)`。提取不迁移运行状态，不证明任意输入下行为等价。桌面只读快照可独立实验，提取需要可编辑的文件草稿。
