# 从已有信号接出支路

[English](../construction.md)

给反相器增加一个跟随 `A` 的输出 `Copy`，确认 `Y` 仍是 `A` 的反相，再另存新文件。

## 在反相器上试接

将 [inverter.circ](../examples/inverter.circ) 复制到空的工作目录。已安装独立包时，用 `vibelogisim guide examples/inverter --json` 查找 `inverter.py` 的路径，电路就在脚本旁边。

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
    doc.apply(draft)
    doc.save("branch.circ")
```

只想预览时，省略 `apply` 和 `save`。退出时未应用的草稿会丢弃。文件工程和草稿都能用 `source()` 读取该修订的 XML。配好 [Java 兼容环境](projects.md#何时需要-java)后，可在应用前用 `draft.picture("branch.png")` 看图。

接手[已授权的工作台窗口](desktop.md)时改用 `Project.attach`，并检查 `doc.apply(draft)` 的回执。保存由工作台决定，省略文件工程的 `doc.save(...)`。

## 找来源端口

- `c.signal("A")` 按唯一标签找输入引脚或已接好的输出引脚，返回可用于接线的端口。每位须有唯一驱动。优先找同宽同序的驱动端，再找同序的分线器或隧道端口。同一导线上优先靠近指定引脚。
- `c.signal("Data", bit=2)` 取第 2 位。没有单独露出这一位的端口时，先放分线器。
- `c.pin("Data")[0].drivers` 列出驱动和位映射。`.source` 要求只有一个整组同序的驱动。用 `src.component` 查看所选端口的元件。

`c.input` 和 `c.output` 返回定义内的端口，`c.place` 返回元件。例如 `gate = c.place("AND Gate", (420, 200), library="#Gates", inputs="2")` 后用 `gate.inputs[0]` 和 `gate.out`。有名称的端口可用 `part["D"]`。

`part.ports` 逐一给出 `index`、`role`、`tooltip`、`direction`、`width` 和 `location`。编辑前用 `part.properties()` 查看含默认值在内的 `value`、能否编辑的 `editable` 和选项 `choices`。值按文件中的字符串格式返回，选项为空仍须通过写入校验。原文件中未识别的字段保留在 `part.attributes`。改配置后重新取端口。

## 只写自己要决定的行列

在 `monitor` 里任选一行。第一行自动选路，第二行从第 130 列引出，第三行还指定经过第 150 行和第 240 列。坐标取 10 的倍数，允许负数。

```python
c.connect(src, copy)
c.connect(src, copy, tap_x=130)
c.connect(src, copy, tap_x=130, y=150, x=240)
```

| 参数 | 走法 |
| --- | --- |
| `tap_x` 或 `tap_y` | 找穿过指定列的横线或指定行的竖线，垂直于原线出发。`tap_x` 先走到 `y` 行，`tap_y` 先走到 `x` 列。 |
| `tap=(x, y)` | 有多处匹配时指定一个点。可从 T 形接点空着的一侧引线。端口、未接通的十字交点和四面已有线的接点不能作分支点。后续路径默认自动选。 |
| `first="horizontal"` 或 `first="vertical"` | 从端口或明确的 `tap` 出发时指定先横还是先竖。`x`、`y` 都给出时用它指定先后。用了 `tap_x` 或 `tap_y` 就省略它。 |
| `x` 或 `y` | 指定转向的列或行。重跑函数时目标随端口位置更新。若所有折点都退化成直线，剩余部分自动连接。 |

多条线可共用 `column = c.pin("Y").location[0] - 20` 这样的坐标。完整指定路径时按源到目标的顺序列出拐点，例如 `c.connect(src, copy, tap=(130, 100), via=[(130, 180)])`。`via` 不能和 `first`、`x`、`y`、`tap_x` 或 `tap_y` 混用。

`src.wires` 沿实际接点追踪，止于本侧隧道，不会转入十字交叉处未接通的另一根线。线段各有 `start` 和 `end`。按坐标直接画折线可用 `c.wire((130, 100), (130, 180), (280, 180))`。

## 几条线一起安排

先放好元件和文字，再排线。下面在原图预览两条新支路。

```python
from vibelogisim import Project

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

正常退出时统一布线，先保留指定路径，再为自动连接尝试多种顺序。失败时整批接线都不生效。

- 每批最多 128 条，新增线合计最多 100 万格。端口和分支点取自进入时的图，要在新线上分支时另起一批。
- 已占用的输入可在同一批里用 [`r.replace_input(target, source)`](partial.md#改接和追加一起检查)，走线参数与 `r.connect(source, target)` 相同。
- 自动避让文字仍可能有遗漏，最后看一次图。

## 在原图下方加一块电路

放置前先找出所有元件和导线的下沿，留出至少四格。`part.bounds` 给出 x、y、宽和高。

```python
edges = [y + h for _, y, _, h in (part.bounds for part in c.components)]
edges.extend(y for w in c.wires for _, y in (w.start, w.end))
top = ((max(edges, default=0) + 9) // 10 + 4) * 10
```

例如用 `monitor(c, "A", (280, top + 40))` 放置新输出。只有对走法有要求的线才需指定路径。

## 核对原图

`before.assert_preserved(c)` 核对同名电路的旧元件和属性、导线覆盖、逐位连接、驱动和依赖。允许分段、增加负载、分支或独立区域。有意改文字或移动元件时，可改完再取快照。

文件工程用 `c.snapshot(other_definitions=True)` 同时保护其余定义。`before.diff(c)` 和 `before.assert_preserved(c, rewire=target)` 见[插入元件并核对改动](changes.md)。位网未确定或存在位宽冲突时，先做[局部检查](partial.md)。

换输入验证功能，另看图面是否清晰。有 Java 兼容环境和当前草稿修订的实测行时，可用 `draft.picture("preview.png", row=report.rows[0])` 画出读数。文件名须未占用。
