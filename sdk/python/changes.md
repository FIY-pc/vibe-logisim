# 在原线上插入元件，核对改动前后的接线与走线

## 只改一个输入

一根总线同时去往几个地方。要在其中一个接收端前插入元件，先选这个输入，再指定新元件和它的位置。以 Y 的输入前插入反相器为例，坐标是新元件的锚点，可以落在将要切开的线上。端口按原生序号从 0 开始。

```python
from vibelogisim import Project

with Project.open("before.circ") as p, p.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    before = c.snapshot(other_definitions=True)
    print(before.branch(y))
    gate = c.insert_before(y, "NOT Gate", (240, 100), library="#Gates",
                           entry=1, output=0, size="20")
    assert y.source == gate.out
    before.assert_preserved(c, rewire=y)
    p.apply(draft)
    p.save("after.circ")
```

`insert_before` 先找原输入的唯一同宽同序驱动，只切走该输入到首个分叉或端口的部分。旧源接到新元件的 entry，新元件的 output 接回原输入。其余端口留空，返回新元件，之后可用 `c.connect` 或 `c.route()` 接线。普通多路选择器可用 `"Multiplexer", library="#Plexers", entry=0, output=3, select="1", width="4", enable="false"`，另一路输入是 1，选择端是 2。向东时可用 `selloc="tr"` 把选择端放在上方。原端口重叠、无法单独切线、意外接触或检查失败时整次插入不生效。元件已经放好则用 [replace_input](partial.md)。

## 核对直接编辑的文件、草稿或提交后的结果

```python
with Project.open("before.circ") as p:
    # 子电路实例没有标签也能按接线找到它，再取输入
    target = p.main.pin("Result")[0].source.component["D"]
    old = p.main.snapshot(other_definitions=True)
with Project.open("after.circ") as q:
    delta = old.diff(q.main)
    print(delta.added, delta.removed_wires, delta.driver_changes)
    delta.assert_preserved(rewire=target)
```

- `old.branch(port)` 沿改前端口的私有支线返回一系列端点对，经过拐点，到分叉或别的端口为止。孤立端口返回空元组。端口必须取自改前的同一张图。
- `old.diff(c)` 接收同名电路或同范围的另一份快照。元件 `added`、`removed`、`modified`（前后成对）按图上地址比较。移到空位记作一删一增。原址换件只报告观测到的变化，不能证明实例身份。接口改变另见 `interfaces`。
- `removed_wires`、`added_wires` 给出实际缺失或新增的水平、垂直区间，以两端坐标表示。旧线分成多段、顺序反转都保留覆盖。连通性另按原生逐位接点检查。`splits` 与 `joins` 给出两版共同端口位如何分开或合并。`driver_changes` 比较接口未变的接收端，逐位给出旧、新驱动，每个驱动写作 (元件 ID, 端口, 位)。未知位网或宽度冲突无法给出完整比较。
- `old.assert_preserved(c)` 和 `old.diff(c).assert_preserved()` 保护旧元件、属性、接口、旧线覆盖、原端口之间的逐位连接和驱动。可增加独立区域、合法分支和新负载。依赖版本变化会拒绝。`rewire=port` 放开该输入的私有支线和驱动关系，改后每位仍需有唯一驱动。`reroute=port` 仅放开该支线的走线。两项均可传多个旧端口的列表。其他支路仍受保护。新驱动是否符合设计意图，需另用 `.source` 或行为实验验证。
- 文件或文件草稿可选 `other_definitions=True`，同时核对同一文件的其余定义，包括内部元件和自定义外观。此时 `other_definitions` 列出有变化的定义名，未选择时为 None。其余定义忽略不同位置元件与导线的排列次序、导线方向、唯一命名的元件属性次序与排版缩进。保留导线端点、自定义外观各层的顺序和未知内容。默认只核对本页元件、接线和走线。项目选项、当前页外观和仿真状态不在此范围。

命令行用 `vibelogisim diff before.circ after.circ [--circuit 名称] [--json]`。成功比较返回 0，能否接受变化由调用者判断。两版独立加载，错误返回 2。外部库需明确允许加载。对相同输入复测可用 [check --before](continuity.md)。
