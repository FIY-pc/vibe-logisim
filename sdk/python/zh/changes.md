# 在旧线上插入元件并核对改动

[English](../changes.md)

## 只改一个输入

安装 SDK 后，在空目录生成一张 `Copy` 跟随 `A`、`Y` 跟随 `B` 的电路。

```sh
vibelogisim run --example repair before.circ
```

给 `Y` 前面加一个反相器。只允许改动通往 `Y` 的支线，核对其余图面和四组输入，再另存新文件。

```python
from vibelogisim import Project

with Project.open("before.circ") as p, p.edit() as draft:
    c = draft.main
    y = c.pin("Y")[0]
    before = c.snapshot(other_definitions=True)
    print(before.branch(y))
    gate = c.insert_before(y, "NOT Gate", (200, 180), library="#Gates",
                           entry=1, output=0, size="20")
    assert y.source == gate.out
    before.assert_preserved(c, rewire=y)
    with draft.simulate() as run:
        for a in (0, 1):
            for b in (0, 1):
                sample = run.set(A=a, B=b)
                assert (sample.read("Copy"), sample.read("Y")) == (a, 1 - b)
    p.apply(draft)
    p.save("after.circ")
```

`insert_before` 接受接收端和新元件的锚点。锚点可以落在即将切开的线上。端口从 0 编号。

- 原输入须有唯一、同宽、同位序的驱动。只拆该输入到首个分叉或端口的支线。
- 旧源接 `entry`，`output` 接回原输入。返回的新元件其余端口留空，用 `c.connect` 或 `c.route()` 补接。
- 端口重叠、支线无法单独切开、意外接触或检查失败时，草稿不变。元件已经放好时用 [`replace_input`](partial.md)。

插入四位选择器可用 `"Multiplexer"`，指定 `library="#Plexers"`、`entry=0`、`output=3`、`select="1"`、`width="4"`、`enable="false"`。端口 1 接另一路输入，端口 2 接选择位。朝东时用 `selloc="tr"` 把选择端放在上方。

## 核对磁盘上的两版

```sh
vibelogisim diff before.circ after.circ
vibelogisim diff before.circ after.circ --circuit main --json
```

两版独立加载，默认比较各自主图。用 `--circuit` 指定同名电路。成功比较返回 0，即便两版有差异也一样。出错返回 2。外部库可能执行代码，确认两份工程及依赖可信后才能加 `--trust-libraries`。验证功能可[用同一组输入复测](continuity.md)。

关掉文件后仍能用快照。指定允许改动的范围时要用原图端口。

```python
from vibelogisim import Project

with Project.open("before.circ") as p:
    target = p.main.pin("Y")[0]
    old = p.main.snapshot(other_definitions=True)
with Project.open("after.circ") as q:
    delta = old.diff(q.main)
    print(delta.added, delta.removed_wires, delta.driver_changes)
    delta.assert_preserved(rewire=target)
```

接收元件没有标签时，可从已知输出反查。例如 `p.main.pin("Result")[0].source.component["D"]` 取到驱动 `Result` 的元件的 D 输入。

## 读懂差异

`old.diff(c)` 接收同名电路或同范围快照。草稿、应用后的工程和单独修改的文件都可以比较。

| 字段 | 含义 |
| --- | --- |
| `added`、`removed`、`modified` | 按位置比较元件。移到空位算一删一增。原址前后成对列出变化，无法据此认定是同一实例。 |
| `interfaces` | 元件接口变化。 |
| `removed_wires`、`added_wires` | 用两端坐标表示增减的水平或垂直区间。反向或分段不会改变覆盖。 |
| `splits`、`joins` | 两版共有的端口位中，哪些断开或接通了。 |
| `driver_changes` | 接口未变的接收端每一位的新旧驱动。每个驱动写成（元件 ID、端口号、位号）。 |

`old.branch(port)` 从原图端口沿弯折追到第一个分叉或其他端口，返回各段端点对。孤立端口返回空元组。位网未决或有位宽冲突时，无法完整比较。

## 指定保护范围

`old.assert_preserved(c)` 和 `old.diff(c).assert_preserved()` 保护旧元件、属性、接口、导线覆盖、逐位连接和驱动。允许增加独立区域、分支和负载。依赖版本变化会导致检查失败。

- `reroute=port` 只允许改变该输入私有支线的走法。
- `rewire=port` 还允许更换驱动。改后每位仍须有唯一驱动，用 `.source` 或仿真确认接对了源。
- 两项都可传入多个原端口组成的列表。其他支线仍受保护。

默认只查本页。文件工程或其草稿加 `other_definitions=True` 后，还会核对文件中其他定义的内容和自定义外观。`delta.other_definitions` 列出变化的定义名，未启用时为 `None`。

比较其他定义时，忽略缩进、导线方向、导线和不同位置元件的排列顺序、唯一命名的元件属性顺序。保留导线端点、外观图层顺序和未知内容。工程选项、当前页外观和仿真状态不在范围内。
