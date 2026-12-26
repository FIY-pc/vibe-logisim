# 从已有信号接出支路，保留原图

例如在 [反相器](examples/inverter.circ) 下方加一个与 A 同相的输出。对打开的工作台也可以将 `Project.open` 换成 `Project.attach`。退出时未应用的草稿会丢弃。工程和草稿都可用 `source()` 读各自修订的 .circ 文本，用 `picture(path)` 查看图面。

修改元件前，用 `component.properties()` 查询当前配置下的属性名、实际值（含默认值）、能否编辑和可选值。例如寄存器的 `width` 有 `value`、`editable` 和 `choices` 三项。值按文件中的字符串格式返回。空的 `choices` 表示没有列出选项，写入仍要经过校验。原文件中未识别的属性会保留在 `attributes` 中。

```python
from vibelogisim import Project

def monitor(c, name, position):
    src = c.signal(name)
    copy = c.output("Copy", position, width=src.width)
    c.connect(src, copy)
    return copy

with Project.open("inverter.circ") as doc, doc.edit() as draft:
    c = draft.main
    before = c.snapshot()
    copy = monitor(c, "A", (280, 180))
    assert c.same_net(c.signal("A"), copy)
    before.assert_preserved(c)
    with draft.simulate() as run:
        for a in (0, 1):
            sample = run.set(A=a)
            assert sample.read("Copy") == a
            assert sample.read("Y") == 1 - a
    draft.picture("branch.png")
    # 要提交这一版时调用 doc.apply(draft)，磁盘工程另用 doc.save()
```

## 找来源，保留端口

- `c.signal("A")` 返回这条信号可用于接线的端口。输入、已接好的输出都能按唯一引脚标签查找。`c.signal("Data", bit=2)` 查第 2 位。逐位要求确定的单一驱动。优先选匹配宽度和位序的驱动端，否则找同序的分线器或隧道端口，同一导线上优先靠近指定引脚的位置。没有单独的取位端口时，请先放置分线器。
- 若要检查实际驱动，`c.pin("Data")[0].drivers` 给出端口及位映射，`.source` 只接受一个完整同序的驱动端。元件可用 `source.component` 取得。`part.bounds` 为实体的 x、y、宽、高。`part.ports` 逐个提供 index、role、tooltip、direction、width、location。
- `c.input` 与 `c.output` 直接返回内部端口，`c.place` 返回元件。例如 `gate = c.place("AND Gate", (420, 200), library="#Gates", inputs="2")`，随后用 `gate.inputs[0]` 和 `gate.out`。有名称的端口可用 `part["名称"]`。改元件配置后重新取端口。

## 只写自己要决定的行列

在上面的函数里任选一种接法。坐标以 10 为一格，允许负数。

```python
c.connect(src, copy)                             # 自动选路，也能从旧线分支
c.connect(src, copy, tap_x=130)                  # 在第 130 列分出，竖走到目标高度，再横入
c.connect(src, copy, tap_x=130, y=150, x=240)    # 先竖到 150 行，横到 240 列，再转向目标
```

- `tap_x` 找源线上穿过该列的横线，`tap_y` 找穿过该行的竖线，随后垂直于原线出发。多个交点时用 `tap=(x, y)` 指定一个。明确给出 `tap` 可以从已有 T 形接点空着的一侧引线。端口、未连接的十字交点和四面已有线的接点不能作分支点。
- 从端口或明确的 `tap` 出发，`first="horizontal"` 先横后竖，`first="vertical"` 先竖后横。用 `x=...` 在指定列转向，或 `y=...` 在指定行转向。两者都有时用 first 指定先后。已有 tap_x 时先走到 y 行，已有 tap_y 时先走到 x 列。目标坐标从端口读取，移动元件后重新运行构建函数即可按新位置计算。若所有折点都退化成直线，剩余路径按自动连接处理。
- 多条线可以共用一个 Python 变量，如 `column = c.pin("Y").location[0] - 20`。需要完全指定折线时仍可用 `c.connect(src, copy, tap=(130, 100), via=[(130, 180)])`。单给 tap 仍会自动选后续路径。不要将 via 与行列参数混用。
- `src.wires` 是通过实际接点可达的线段，各有 start 和 end。不会跟到十字交叉的另一根线或隧道另一端。按坐标画折线用 `c.wire((130, 100), (130, 180), (280, 180))`。改接已有输入见[局部接线](partial.md)。

## 几条线一起安排

放好元件和文字后，相关的线可以放在同一批。仍用相同的接线参数。

```python
with Project.open("inverter.circ") as doc, doc.edit() as draft:
    c = draft.main
    a, b = c.signal("A"), c.signal("Y")
    p = c.output("CopyA", (280, 220))
    q = c.output("CopyY", (280, 160))
    with c.route() as r:
        r.connect(b, q)
        r.connect(a, p, tap_x=130)
    assert c.same_net(a, p) and c.same_net(b, q)
```

退出时统一安排，先留出指定路径，再为自动连接尝试多种顺序。每批最多 128 条，新增线合计最多 100 万格。端口与分支均取自进入时的图，需从新画的线分支时另起一批。批次内用 `r.connect(source, target)` 排队。已有线路需要换接时，可在同一批中调用 [`r.replace_input(target, source)`](partial.md#改接和追加一起检查)，两者接受相同的走线参数。接线失败不会留下部分连线。自动避让已有文字是尽力而为，仍需在草稿看图。

## 在已有图的下方加一块电路

将位置留给项目中的函数。在放置新元件之前取一次下沿，把新区域的坐标相对于它来写。下面以 10 为一格，留出至少四格。

```python
edges = [y + h for _, y, _, h in (part.bounds for part in c.components)]
edges.extend(y for w in c.wires for _, y in (w.start, w.end))
top = ((max(edges, default=0) + 9) // 10 + 4) * 10
```

例如用 `monitor(c, "A", (280, top + 40))` 放置输出。自动走线只看当时的图面，想避让的文字应先摆好。如果某一根线有特定的走法，只给那一根指定分支或拐点。

## 核对增量

[在原线上插入元件、检查改接](changes.md)可用 `c.insert_before(...)`、`before.diff(c)` 和 `before.assert_preserved(c, rewire=target)`。

`before.assert_preserved(c)` 针对同名的一张电路，检查旧元件及属性、导线路径覆盖、旧端口之间逐位连接和是否引入新驱动。增加接收端、分段、分支或增加独立区域均可。故意改动已有文字或位置时可以先做这些改动再取快照。含未决位网或位宽冲突时整图核对会拒绝。同时核对依赖版本。要保护文件其他定义，用 `c.snapshot(other_definitions=True)`。外观可读性和电路行为需另行验证。可用 `draft.picture("preview.png", row=report.rows[0])` 画当前草稿的实测行，文件名须未占用。
